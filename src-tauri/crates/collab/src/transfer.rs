//! File transfer over the session connection, either direction (media sync).
//!
//! The *receiver* drives a transfer: it asks for a file by an app-defined key
//! ([`FileMsg::Request`]); the sender's app decides which local file that is
//! and serves it, which hashes the file and answers with an
//! [`FileMsg::Offer`]; the receiver's app accepts (or not), and then pulls the
//! file one chunk at a time ([`FileMsg::Pull`] / [`FileMsg::Chunk`]). Pulling
//! is the flow control: nothing is sent that wasn't asked for, so a large
//! video can't flood the connection or the receiver's memory.
//!
//! Files land in one directory, named by their SHA-256: an interrupted
//! transfer resumes from its `.part` file, a file received before isn't
//! fetched again, and a file whose content doesn't match its hash is thrown
//! away rather than kept.
//!
//! Paths only ever come from the serving machine's own app, never from the
//! peer: a request carries an opaque key, which the app resolves (and may
//! refuse).

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use data_encoding::BASE64;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Bytes per chunk. Base64 grows it by a third; well under the frame limit.
pub const CHUNK_BYTES: usize = 256 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// The transfer messages, sent in either direction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FileMsg {
    /// "Send me the file you know as `key`." Opaque to Rust.
    Request {
        transfer_id: String,
        key: Value,
    },
    /// The file exists and this is what it is.
    Offer {
        transfer_id: String,
        hash: String,
        size: u64,
        name: String,
    },
    Unavailable {
        transfer_id: String,
        reason: String,
    },
    /// The receiver wants the bytes from `offset`.
    Pull {
        transfer_id: String,
        offset: u64,
    },
    Chunk {
        transfer_id: String,
        offset: u64,
        /// Base64.
        data: String,
        eof: bool,
    },
}

/// What a transfer tells the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FileEvent {
    /// The peer asks for a file: serve or deny it.
    Request {
        transfer_id: String,
        key: Value,
    },
    /// The peer can send the file: accept (or cancel) it.
    Offer {
        transfer_id: String,
        hash: String,
        size: u64,
        name: String,
    },
    Unavailable {
        transfer_id: String,
        reason: String,
    },
    Progress {
        transfer_id: String,
        received: u64,
        size: u64,
    },
    /// Received and verified; it's at `path`.
    Done {
        transfer_id: String,
        hash: String,
        path: String,
    },
    Failed {
        transfer_id: String,
        reason: String,
    },
}

enum Transfer {
    Serving {
        path: PathBuf,
        size: u64,
    },
    Receiving {
        hash: String,
        size: u64,
        part: PathBuf,
        target: PathBuf,
        received: u64,
        hasher: Sha256,
        last_progress: Instant,
    },
}

/// What to do after a chunk arrived.
#[derive(Debug, PartialEq, Eq)]
pub enum ChunkOutcome {
    /// Not for an active transfer (or out of order): ignore it.
    Ignore,
    /// Ask for the next chunk; report progress when due.
    Next {
        pull: FileMsg,
        progress: Option<FileEvent>,
    },
    /// Finished (verified) or failed.
    Finished(FileEvent),
}

/// What accepting an offer means.
#[derive(Debug, PartialEq, Eq)]
pub enum Accepted {
    /// Start (or resume) pulling.
    Pull(FileMsg),
    /// The file is already here; nothing to transfer.
    AlreadyHave(PathBuf),
}

/// Active transfers on this machine (as sender and receiver).
pub struct Transfers {
    dir: PathBuf,
    active: Mutex<HashMap<String, Transfer>>,
}

fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A safe file extension: 1-8 ASCII alphanumerics, lowercased.
fn clean_ext(ext: &str) -> Option<String> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    (!ext.is_empty() && ext.len() <= 8 && ext.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then_some(ext)
}

/// SHA-256 and size of a file, streamed.
pub fn hash_file(path: &Path) -> io::Result<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut size = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((data_encoding::HEXLOWER.encode(&hasher.finalize()), size))
}

impl Transfers {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            active: Mutex::new(HashMap::new()),
        }
    }

    fn active(&self) -> MutexGuard<'_, HashMap<String, Transfer>> {
        self.active
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Offer `path` for `transfer_id`. Hashes the whole file: call it off the
    /// async runtime for large files.
    pub fn serve(&self, transfer_id: &str, path: &Path) -> io::Result<FileMsg> {
        let (hash, size) = hash_file(path)?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        self.active().insert(
            transfer_id.to_string(),
            Transfer::Serving {
                path: path.to_path_buf(),
                size,
            },
        );
        Ok(FileMsg::Offer {
            transfer_id: transfer_id.to_string(),
            hash,
            size,
            name,
        })
    }

    /// Accept an offer: resume from an earlier partial download of the same
    /// content, or skip it if the file is already here. Reads the partial
    /// file to resume its hash: call it off the async runtime.
    pub fn accept(
        &self,
        transfer_id: &str,
        hash: &str,
        size: u64,
        ext: &str,
    ) -> Result<Accepted, String> {
        let hash = hash.to_ascii_lowercase();
        if !is_hash(&hash) {
            return Err("invalid hash".into());
        }
        let ext = clean_ext(ext).unwrap_or_else(|| "bin".into());
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let target = self.dir.join(format!("{hash}.{ext}"));
        if fs::metadata(&target).is_ok_and(|m| m.len() == size) {
            return Ok(Accepted::AlreadyHave(target));
        }
        let part = self.dir.join(format!("{hash}.part"));
        let mut hasher = Sha256::new();
        let mut received = 0u64;
        if let Ok(meta) = fs::metadata(&part) {
            if meta.len() <= size {
                // Resume: re-hash what's already there.
                let mut file = File::open(&part).map_err(|e| e.to_string())?;
                let mut buf = vec![0u8; 1024 * 1024];
                loop {
                    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
                    if n == 0 {
                        break;
                    }
                    hasher.update(&buf[..n]);
                    received += n as u64;
                }
            } else {
                let _ = fs::remove_file(&part);
            }
        }
        self.active().insert(
            transfer_id.to_string(),
            Transfer::Receiving {
                hash,
                size,
                part,
                target,
                received,
                hasher,
                last_progress: Instant::now(),
            },
        );
        Ok(Accepted::Pull(FileMsg::Pull {
            transfer_id: transfer_id.to_string(),
            offset: received,
        }))
    }

    /// The peer pulls from a file we serve: the chunk to send back.
    pub fn on_pull(&self, transfer_id: &str, offset: u64) -> Option<FileMsg> {
        let (path, size) = match self.active().get(transfer_id) {
            Some(Transfer::Serving { path, size }) => (path.clone(), *size),
            _ => return None,
        };
        let unavailable = |reason: &str| FileMsg::Unavailable {
            transfer_id: transfer_id.to_string(),
            reason: reason.to_string(),
        };
        if offset > size {
            return Some(unavailable("bad-offset"));
        }
        let read = || -> io::Result<Vec<u8>> {
            let mut file = File::open(&path)?;
            file.seek(SeekFrom::Start(offset))?;
            let mut buf = vec![0u8; CHUNK_BYTES];
            let mut filled = 0;
            while filled < buf.len() {
                let n = file.read(&mut buf[filled..])?;
                if n == 0 {
                    break;
                }
                filled += n;
            }
            buf.truncate(filled);
            Ok(buf)
        };
        let Ok(bytes) = read() else {
            self.active().remove(transfer_id);
            return Some(unavailable("read-failed"));
        };
        let eof = offset + bytes.len() as u64 >= size;
        if eof {
            self.active().remove(transfer_id);
        }
        Some(FileMsg::Chunk {
            transfer_id: transfer_id.to_string(),
            offset,
            data: BASE64.encode(&bytes),
            eof,
        })
    }

    /// A chunk arrived for a file we receive.
    pub fn on_chunk(&self, transfer_id: &str, offset: u64, data: &str, eof: bool) -> ChunkOutcome {
        let mut active = self.active();
        let Some(Transfer::Receiving {
            size,
            part,
            received,
            hasher,
            last_progress,
            ..
        }) = active.get_mut(transfer_id)
        else {
            return ChunkOutcome::Ignore;
        };
        if offset != *received {
            return ChunkOutcome::Ignore;
        }
        let failed = |reason: &str| {
            ChunkOutcome::Finished(FileEvent::Failed {
                transfer_id: transfer_id.to_string(),
                reason: reason.to_string(),
            })
        };
        let Ok(bytes) = BASE64.decode(data.as_bytes()) else {
            active.remove(transfer_id);
            return failed("corrupt-chunk");
        };
        if *received + bytes.len() as u64 > *size {
            active.remove(transfer_id);
            return failed("too-long");
        }
        let write = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&*part)
            .and_then(|mut f| f.write_all(&bytes));
        if write.is_err() {
            active.remove(transfer_id);
            return failed("write-failed");
        }
        hasher.update(&bytes);
        *received += bytes.len() as u64;

        if eof || *received == *size {
            let Some(Transfer::Receiving {
                hash,
                size,
                part,
                target,
                received,
                hasher,
                ..
            }) = active.remove(transfer_id)
            else {
                return ChunkOutcome::Ignore;
            };
            let actual = data_encoding::HEXLOWER.encode(&hasher.finalize());
            if received != size || actual != hash {
                let _ = fs::remove_file(&part);
                return failed("hash-mismatch");
            }
            if fs::rename(&part, &target).is_err() {
                return failed("write-failed");
            }
            return ChunkOutcome::Finished(FileEvent::Done {
                transfer_id: transfer_id.to_string(),
                hash,
                path: target.to_string_lossy().into_owned(),
            });
        }

        let progress = (last_progress.elapsed() >= PROGRESS_INTERVAL).then(|| {
            *last_progress = Instant::now();
            FileEvent::Progress {
                transfer_id: transfer_id.to_string(),
                received: *received,
                size: *size,
            }
        });
        ChunkOutcome::Next {
            pull: FileMsg::Pull {
                transfer_id: transfer_id.to_string(),
                offset: *received,
            },
            progress,
        }
    }

    /// Stop a transfer (the partial file stays, for resuming later).
    pub fn cancel(&self, transfer_id: &str) {
        self.active().remove(transfer_id);
    }

    /// Handle a transfer message from the peer. `send` delivers our reply to
    /// that peer; `emit` reports to the app.
    pub fn handle(
        &self,
        msg: FileMsg,
        mut send: impl FnMut(FileMsg),
        mut emit: impl FnMut(FileEvent),
    ) {
        match msg {
            FileMsg::Request { transfer_id, key } => {
                emit(FileEvent::Request { transfer_id, key });
            }
            FileMsg::Offer {
                transfer_id,
                hash,
                size,
                name,
            } => emit(FileEvent::Offer {
                transfer_id,
                hash,
                size,
                name,
            }),
            FileMsg::Unavailable {
                transfer_id,
                reason,
            } => {
                self.cancel(&transfer_id);
                emit(FileEvent::Unavailable {
                    transfer_id,
                    reason,
                });
            }
            FileMsg::Pull {
                transfer_id,
                offset,
            } => {
                if let Some(reply) = self.on_pull(&transfer_id, offset) {
                    send(reply);
                }
            }
            FileMsg::Chunk {
                transfer_id,
                offset,
                data,
                eof,
            } => match self.on_chunk(&transfer_id, offset, &data, eof) {
                ChunkOutcome::Ignore => {}
                ChunkOutcome::Next { pull, progress } => {
                    send(pull);
                    if let Some(p) = progress {
                        emit(p);
                    }
                }
                ChunkOutcome::Finished(event) => emit(event),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lumenlive-transfer-{name}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Run a whole transfer between two `Transfers`, like two machines would.
    fn transfer(sender: &Transfers, receiver: &Transfers, path: &Path) -> Vec<FileEvent> {
        let offer = sender.serve("t", path).unwrap();
        let FileMsg::Offer { hash, size, .. } = offer else {
            panic!()
        };
        let mut wire = vec![match receiver.accept("t", &hash, size, "mp4").unwrap() {
            Accepted::Pull(p) => p,
            Accepted::AlreadyHave(_) => return vec![],
        }];
        let events = RefCell::new(Vec::new());
        while let Some(msg) = wire.pop() {
            let out = RefCell::new(Vec::new());
            let to_receiver = matches!(msg, FileMsg::Chunk { .. });
            let side = if to_receiver { receiver } else { sender };
            side.handle(
                msg,
                |m| out.borrow_mut().push(m),
                |e| events.borrow_mut().push(e),
            );
            wire.extend(out.into_inner());
        }
        events.into_inner()
    }

    #[test]
    fn transfers_a_multi_chunk_file_and_verifies_it() {
        let src = temp_dir("src");
        let dst = temp_dir("dst");
        let content: Vec<u8> = (0..(CHUNK_BYTES * 3 + 123))
            .map(|i| (i % 251) as u8)
            .collect();
        let path = src.join("video.mp4");
        fs::write(&path, &content).unwrap();

        let sender = Transfers::new(src.clone());
        let receiver = Transfers::new(dst.clone());
        let events = transfer(&sender, &receiver, &path);
        let Some(FileEvent::Done {
            path: out, hash, ..
        }) = events.last().cloned()
        else {
            panic!("expected done, got {events:?}")
        };
        assert_eq!(fs::read(&out).unwrap(), content);
        assert_eq!(hash, hash_file(&path).unwrap().0);
        assert!(out.ends_with(&format!("{hash}.mp4")));

        // A second time, the file is already there.
        let offer = sender.serve("t2", &path).unwrap();
        let FileMsg::Offer { hash, size, .. } = offer else {
            panic!()
        };
        assert!(matches!(
            receiver.accept("t2", &hash, size, "mp4").unwrap(),
            Accepted::AlreadyHave(_)
        ));
    }

    #[test]
    fn resumes_from_a_partial_download() {
        let src = temp_dir("src");
        let dst = temp_dir("dst");
        let content: Vec<u8> = (0..(CHUNK_BYTES * 2 + 7)).map(|i| (i % 13) as u8).collect();
        let path = src.join("clip.mov");
        fs::write(&path, &content).unwrap();
        let (hash, size) = hash_file(&path).unwrap();
        // An earlier attempt got the first chunk.
        fs::write(dst.join(format!("{hash}.part")), &content[..CHUNK_BYTES]).unwrap();

        let sender = Transfers::new(src);
        let receiver = Transfers::new(dst);
        sender.serve("t", &path).unwrap();
        let Accepted::Pull(FileMsg::Pull { offset, .. }) =
            receiver.accept("t", &hash, size, "mov").unwrap()
        else {
            panic!()
        };
        assert_eq!(offset, CHUNK_BYTES as u64);
        let events = transfer(&sender, &receiver, &path);
        let Some(FileEvent::Done { path: out, .. }) = events.last().cloned() else {
            panic!("{events:?}")
        };
        assert_eq!(fs::read(out).unwrap(), content);
    }

    #[test]
    fn rejects_content_that_does_not_match_its_hash() {
        let dst = temp_dir("dst");
        let receiver = Transfers::new(dst.clone());
        let fake_hash = "0".repeat(64);
        receiver.accept("t", &fake_hash, 3, "png").unwrap();
        let outcome = receiver.on_chunk("t", 0, &BASE64.encode(b"abc"), true);
        assert_eq!(
            outcome,
            ChunkOutcome::Finished(FileEvent::Failed {
                transfer_id: "t".into(),
                reason: "hash-mismatch".into(),
            })
        );
        assert!(!dst.join(format!("{fake_hash}.part")).exists());
        assert!(!dst.join(format!("{fake_hash}.png")).exists());
    }

    #[test]
    fn ignores_chunks_nobody_asked_for_and_overlong_files() {
        let receiver = Transfers::new(temp_dir("dst"));
        assert_eq!(receiver.on_chunk("nope", 0, "", true), ChunkOutcome::Ignore);
        receiver.accept("t", &"a".repeat(64), 2, "png").unwrap();
        assert_eq!(
            receiver.on_chunk("t", 5, &BASE64.encode(b"ab"), false),
            ChunkOutcome::Ignore,
            "out of order"
        );
        assert!(matches!(
            receiver.on_chunk("t", 0, &BASE64.encode(b"abc"), false),
            ChunkOutcome::Finished(FileEvent::Failed { .. })
        ));
    }

    #[test]
    fn validates_hashes_and_extensions() {
        let receiver = Transfers::new(temp_dir("dst"));
        assert!(receiver.accept("t", "../../etc", 1, "png").is_err());
        assert_eq!(clean_ext(".MP4").as_deref(), Some("mp4"));
        assert_eq!(clean_ext("../x"), None);
        assert_eq!(clean_ext("toolongext"), None);
    }

    #[test]
    fn only_serves_registered_files() {
        let sender = Transfers::new(temp_dir("src"));
        assert_eq!(sender.on_pull("unknown", 0), None);
    }
}
