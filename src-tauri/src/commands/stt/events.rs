//! Transcript-event processing: consumes `TranscriptEvent`s from the STT
//! provider, emits `transcript_partial`/`transcript_final` to the frontend, and
//! fans transcripts out to the background detection workers (direct and semantic)
//! without ever blocking transcript delivery.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use super::TranscriptRecorder;

use lumenlive_stt::TranscriptEvent;

use crate::events::{
    TranscriptPayload, EVENT_TRANSCRIPT_FINAL, EVENT_TRANSCRIPT_PARTIAL,
};

use super::detection::{
    check_slide_command, check_translation_command, check_verse_command, run_direct_detection,
    run_semantic_detection, run_semantic_partial_detection,
};
use super::truncate_safe;

/// Minimum words before a partial is worth a semantic search.
const SEMANTIC_PARTIAL_MIN_WORDS: usize = 5;
/// Minimum spacing between semantic searches on partials.
const SEMANTIC_PARTIAL_INTERVAL: Duration = Duration::from_millis(1000);
/// Minimum words a growing partial must add since the last search. Partials
/// re-emit every ~100ms as a word fills in ("exper" → "experien"), and one
/// more word rarely changes the nearest verses — a live 11-minute session
/// logged 929 partial suggestions, ~1.4/s, almost all below the panel floor.
const SEMANTIC_PARTIAL_MIN_NEW_WORDS: usize = 3;

/// Whether a changed partial should trigger a (panel-only) semantic search.
///
/// `since_last` is the time since the previous partial search in this
/// utterance (`None` for the first). A partial that *revises* earlier words
/// rather than extending them is due as soon as the interval allows; one that
/// only extends must also add [`SEMANTIC_PARTIAL_MIN_NEW_WORDS`] words.
fn semantic_partial_due(transcript: &str, last: &str, since_last: Option<Duration>) -> bool {
    let words = transcript.split_whitespace().count();
    if words < SEMANTIC_PARTIAL_MIN_WORDS || transcript == last {
        return false;
    }
    let Some(elapsed) = since_last else {
        return true;
    };
    if elapsed < SEMANTIC_PARTIAL_INTERVAL {
        return false;
    }
    let last_words: Vec<&str> = last.split_whitespace().collect();
    let extends = transcript
        .split_whitespace()
        .zip(&last_words)
        .take(last_words.len().saturating_sub(1)) // last word may still be filling in
        .all(|(a, b)| a == *b);
    !extends || words >= last_words.len() + SEMANTIC_PARTIAL_MIN_NEW_WORDS
}

/// A final utterance shorter than this is joined onto the previous one for
/// semantic search. Endpointing often splits a preacher's sentence or quote
/// mid-thought ("That means I can." / "If you." / "Can change your faith,…"),
/// and a 2-4 word fragment carries too little meaning to match — or falls under
/// the semantic worker's own 5-word minimum and is never searched at all.
const SEMANTIC_SHORT_UTTERANCE_WORDS: usize = 8;
/// How recent the previous utterance must be to count as the same thought.
const SEMANTIC_JOIN_WINDOW: Duration = Duration::from_secs(6);

/// The text to run final semantic detection on: `current`, prefixed with the
/// previous utterance when `current` is a short fragment that followed it
/// closely. `prev` is the previous utterance and the time since it was
/// dispatched. Only ever joins one utterance back, so context can't snowball.
fn semantic_query(prev: Option<(&str, Duration)>, current: &str) -> String {
    match prev {
        Some((prev, since))
            if since <= SEMANTIC_JOIN_WINDOW
                && current.split_whitespace().count() < SEMANTIC_SHORT_UTTERANCE_WORDS =>
        {
            format!("{prev} {current}")
        }
        _ => current.to_string(),
    }
}

/// Spawn the transcript-processing task set: two background detection workers
/// (semantic, and direct) plus the event consumer that drives them. All
/// three run on the tokio runtime; detection work uses `spawn_blocking` so mutex
/// locks / ONNX inference / DB I/O never starve the async runtime (WebSocket
/// readers, event emitters).
#[expect(
    clippy::too_many_lines,
    reason = "single transcript-event consumer loop; per-arm latency flags and \
              queue counters are threaded through one closure, so splitting the \
              match arms would fragment the hot path (cf. run_semantic_detection)"
)]
pub(super) fn spawn_transcript_processing(
    app: &AppHandle,
    mut event_rx: tokio::sync::mpsc::Receiver<TranscriptEvent>,
    stt_active: &Arc<AtomicBool>,
) {
    let evt_active = stt_active.clone();
    let event_app = app.clone();

    // Final semantic detection channel — non-blocking, drops if busy.
    let (semantic_tx, mut semantic_rx) = tokio::sync::mpsc::channel::<String>(4);

    // Keep the newest interim while inference is busy, rather than retaining
    // an old partial and dropping every newer, more complete quotation.
    let (semantic_partial_tx, mut semantic_partial_rx) =
        tokio::sync::watch::channel(String::new());

    // Background direct-detection channel, non-blocking. The bool is
    // `is_final`: partials populate the panel only, while finals run the full
    // merge and auto-queue path.
    let (detect_tx, mut detect_rx) = tokio::sync::mpsc::channel::<(String, bool)>(16);

    // [DIAG] Counters so we can see whether transcripts are being dropped
    // because the detection workers can't keep up. Logged every 25 sends
    // alongside current queue depth.
    let detect_sent = Arc::new(AtomicU64::new(0));
    let detect_dropped = Arc::new(AtomicU64::new(0));
    let semantic_sent = Arc::new(AtomicU64::new(0));
    let semantic_dropped = Arc::new(AtomicU64::new(0));

    // Spawn semantic detection worker (runs ONNX inference without blocking transcript).
    // Uses spawn_blocking so ONNX doesn't starve the tokio async runtime
    // (WebSocket readers, event emitters, etc.).
    let sem_app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                biased;
                Some(text) = semantic_rx.recv() => {
                    let app_clone = sem_app.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        run_semantic_detection(&app_clone, &text);
                    })
                    .await;
                }
                Ok(()) = semantic_partial_rx.changed() => {
                    let text = semantic_partial_rx.borrow_and_update().clone();
                    if text.is_empty() {
                        continue;
                    }
                    let app_clone = sem_app.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        run_semantic_partial_detection(&app_clone, &text);
                    })
                    .await;
                }
                else => break,
            }
        }
    });

    // Spawn the direct-detection worker without blocking transcript delivery.
    // Uses spawn_blocking so mutex locks and DB I/O don't starve the tokio runtime.
    let det_app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some((transcript, is_final)) = detect_rx.recv().await {
            let app_clone = det_app.clone();
            let _ = tokio::task::spawn_blocking(move || {
                run_direct_detection(&app_clone, &transcript, is_final);
            })
            .await;
        }
    });

    let detect_sent_evt = detect_sent.clone();
    let detect_dropped_evt = detect_dropped.clone();
    let semantic_sent_evt = semantic_sent.clone();
    let semantic_dropped_evt = semantic_dropped.clone();

    tauri::async_runtime::spawn(async move {
        // [LATENCY] First-transcript instrumentation. Attributes "slow first
        // transcript" to its real cause by timing the first partial/final
        // against three reference points: session start, the cloud connect, and
        // when the speaker actually started talking. Logged once per session.
        let session_start = Instant::now();
        let mut connected_at: Option<Instant> = None;
        let mut speech_started_at: Option<Instant> = None;
        let mut first_partial_logged = false;
        let mut first_final_logged = false;
        // Last partial text sent to direct detection. The provider re-emits the
        // same interim ~1x/sec; skipping unchanged repeats avoids redundant
        // detect() passes. Cleared on each final so the next utterance re-detects.
        let mut last_partial_detect = String::new();
        let mut last_semantic_partial = String::new();
        let mut last_semantic_partial_at: Option<Instant> = None;


        // Final semantic dispatch is gated to utterance boundaries so ONNX
        // (~300-600ms) runs once per final utterance. Two
        // boundary signals feed it: `speech_final` (fast, ~endpointing latency)
        // when the provider attaches it, and `UtteranceEnd` (reliable) as the
        // fallback for utterances where the provider never marks a final
        // `speech_final` — otherwise such an utterance would never reach the
        // semantic worker.
        let send_semantic = |text: String| {
            if semantic_tx.try_send(text).is_ok() {
                let n = semantic_sent_evt.fetch_add(1, Ordering::Relaxed) + 1;
                if n % 25 == 0 {
                    let depth = semantic_tx.max_capacity() - semantic_tx.capacity();
                    let dropped = semantic_dropped_evt.load(Ordering::Relaxed);
                    log::info!(
                        "[QUEUE] semantic_tx sent={n} dropped={dropped} depth={depth}/{}",
                        semantic_tx.max_capacity()
                    );
                }
            } else {
                let d = semantic_dropped_evt.fetch_add(1, Ordering::Relaxed) + 1;
                let sent = semantic_sent_evt.load(Ordering::Relaxed);
                log::warn!(
                    "[QUEUE] semantic_tx DROPPED (consumer behind) sent={sent} dropped={d}"
                );
            }
        };
        // Most recent final not yet dispatched to semantic. Cleared as soon as a
        // dispatch happens, so `speech_final` and `UtteranceEnd` can't both fire
        // ONNX for the same utterance.
        let mut last_final_text = String::new();
        // The previous utterance dispatched to semantic, for joining onto a
        // short follow-up (see `semantic_query`).
        let mut prev_semantic: Option<(String, Instant)> = None;

        while let Some(event) = event_rx.recv().await {
            if !evt_active.load(Ordering::SeqCst) {
                break;
            }

            match event {
                TranscriptEvent::Partial { transcript, .. } => {
                    if !transcript.is_empty() {
                        if !first_partial_logged {
                            first_partial_logged = true;
                            let after_connect = connected_at.map_or_else(
                                || "n/a".to_string(),
                                |t| format!("{:?}", t.elapsed()),
                            );
                            let after_speech = speech_started_at.map_or_else(
                                || "n/a".to_string(),
                                |t| format!("{:?}", t.elapsed()),
                            );
                            log::info!(
                                "[LATENCY] first partial: {:?} after start | {after_connect} after connect | {after_speech} after speech-start",
                                session_start.elapsed()
                            );
                        }
                        let t0 = std::time::Instant::now();
                        let _ = event_app.emit(
                            EVENT_TRANSCRIPT_PARTIAL,
                            TranscriptPayload {
                                text: transcript.clone(),
                                is_final: false,
                                confidence: 0.0,
                            },
                        );

                        // Check for translation commands on partials too (cheap string matching)
                        // This makes translation switching feel instant without waiting for speech_final
                        check_translation_command(&event_app, &transcript);

                        // Detect-on-partials: feed changed partials into the
                        // direct detector so a spoken reference lands in the AI
                        // Detections panel seconds before the utterance's final
                        // arrives. Partials populate the *panel only* (via the
                        // `verse_detections_partial` event, which bypasses the
                        // merger); auto-display to live and auto-queue stay gated
                        // to finals so a later-revised partial can't flicker the
                        // audience screen or arm the anti-flood cooldown. Drop
                        // silently if the worker is busy — the final re-runs it.
                        if transcript != last_partial_detect {
                            last_partial_detect.clone_from(&transcript);
                            // Record + log the (changed) partial verbatim: the
                            // instant-display path fires from partials, so the
                            // interim stream is needed to diagnose a false verse.
                            log::info!("[TRANSCRIPT] partial: {transcript:?}");
                            if let Ok(mut rec) =
                                event_app.state::<Mutex<TranscriptRecorder>>().lock()
                            {
                                rec.partial(&transcript);
                            }
                            let _ = detect_tx.try_send((transcript.clone(), false));

                            // Semantic partials are panel-only suggestions. Keep
                            // them sparse because each update may run ONNX, and
                            // let the final semantic job take priority.
                            if semantic_partial_due(
                                &transcript,
                                &last_semantic_partial,
                                last_semantic_partial_at.map(|last| last.elapsed()),
                            ) {
                                last_semantic_partial.clone_from(&transcript);
                                last_semantic_partial_at = Some(Instant::now());
                                let _ = semantic_partial_tx.send(transcript.clone());
                            }
                        }
                        log::debug!("[EVT] Partial processed in {:?}", t0.elapsed());
                    }
                }
                TranscriptEvent::Final {
                    transcript,
                    confidence,
                    speech_final,
                    ..
                } => {
                    if !transcript.is_empty() {
                        // Verbatim record of every final segment, independent of
                        // detection. This is the ground truth of "what was said";
                        // pair it with the [DET-*] lines to diagnose a spoken
                        // phrase resolving to the wrong verse.
                        log::info!(
                            "[TRANSCRIPT] final (conf {:.0}%, speech_final={speech_final}): {transcript:?}",
                            confidence * 100.0
                        );
                        if let Ok(mut rec) =
                            event_app.state::<Mutex<TranscriptRecorder>>().lock()
                        {
                            rec.final_segment(&transcript, confidence, speech_final);
                        }
                        if !first_final_logged {
                            first_final_logged = true;
                            let after_connect = connected_at.map_or_else(
                                || "n/a".to_string(),
                                |t| format!("{:?}", t.elapsed()),
                            );
                            let after_speech = speech_started_at.map_or_else(
                                || "n/a".to_string(),
                                |t| format!("{:?}", t.elapsed()),
                            );
                            log::info!(
                                "[LATENCY] first final: {:?} after start | {after_connect} after connect | {after_speech} after speech-start",
                                session_start.elapsed()
                            );
                        }
                        let t0 = std::time::Instant::now();
                        // Emit as permanent transcript segment IMMEDIATELY
                        // (never blocked by detection work)
                        let _ = event_app.emit(
                            EVENT_TRANSCRIPT_FINAL,
                            TranscriptPayload {
                                text: transcript.clone(),
                                is_final: true,
                                confidence,
                            },
                        );

                        // Check for translation commands (cheap, <1ms, stays inline)
                        check_translation_command(&event_app, &transcript);

                        // Check for spoken verse commands — relative steps
                        // ("next verse", "skip the next two verses") and absolute
                        // jumps ("go to the third verse", "verse 5"). Finals ONLY:
                        // verse commands aren't idempotent, so running them on
                        // volatile partials would double-fire when the final
                        // repeats the phrase.
                        check_verse_command(&event_app, &transcript);

                        // Check for spoken schedule commands — "next slide",
                        // "previous slide". Drives the schedule list, kept
                        // separate from verse commands (keyword-disjoint at the
                        // detector). Finals ONLY, same non-idempotency reason as
                        // check_verse_command above.
                        check_slide_command(&event_app, &transcript);

                        // A final closes the utterance: reset the partial-dedup
                        // guard so the next utterance's partials re-detect fresh.
                        last_partial_detect.clear();
                        last_semantic_partial.clear();
                        last_semantic_partial_at = None;
                        // Discard an interim still waiting behind inference;
                        // the final job now carries the complete utterance.
                        if speech_final {
                            let _ = semantic_partial_tx.send(String::new());
                        }

                        // Fire-and-forget: detection runs in background thread pool.
                        // Event consumer proceeds immediately to next transcript.
                        if let Ok(()) = detect_tx.try_send((transcript.clone(), true)) {
                            let n = detect_sent_evt.fetch_add(1, Ordering::Relaxed) + 1;
                            if n % 25 == 0 {
                                let depth = detect_tx.max_capacity() - detect_tx.capacity();
                                let dropped = detect_dropped_evt.load(Ordering::Relaxed);
                                log::info!(
                                    "[QUEUE] detect_tx sent={n} dropped={dropped} depth={depth}/{}",
                                    detect_tx.max_capacity()
                                );
                            }
                        } else {
                            let d = detect_dropped_evt.fetch_add(1, Ordering::Relaxed) + 1;
                            let sent = detect_sent_evt.load(Ordering::Relaxed);
                            log::warn!(
                                "[QUEUE] detect_tx DROPPED (consumer behind) sent={sent} dropped={d}"
                            );
                        }

                        // Semantic detection runs ONNX vector search (~300-600ms),
                        // so gate it to utterance boundaries instead of every
                        // partial fragment. When the provider marks the boundary
                        // on this final (`speech_final`), dispatch now for the
                        // lowest latency; otherwise remember it so the
                        // `UtteranceEnd` fallback below dispatches it once the
                        // boundary arrives.
                        if speech_final {
                            send_semantic(semantic_query(
                                prev_semantic.as_ref().map(|(t, at)| (t.as_str(), at.elapsed())),
                                &transcript,
                            ));
                            prev_semantic = Some((transcript.clone(), Instant::now()));
                            last_final_text.clear();
                        } else {
                            last_final_text.clone_from(&transcript);
                        }

                        log::debug!("[EVT] Final processed in {:?} ({:?})", t0.elapsed(), truncate_safe(&transcript, 40));
                    }
                }
                TranscriptEvent::UtteranceEnd => {
                    // Reliable utterance boundary from the provider. Dispatch the
                    // last final that `speech_final` never covered, so without
                    // this the phrase/semantic path would silently miss it.
                    if !last_final_text.is_empty() {
                        let text = std::mem::take(&mut last_final_text);
                        send_semantic(semantic_query(
                            prev_semantic.as_ref().map(|(t, at)| (t.as_str(), at.elapsed())),
                            &text,
                        ));
                        prev_semantic = Some((text, Instant::now()));
                    }
                }
                TranscriptEvent::SpeechStarted => {
                    // Capture the first utterance's onset for latency attribution.
                    if speech_started_at.is_none() {
                        speech_started_at = Some(Instant::now());
                    }
                    let _ = event_app.emit("stt_speech_started", ());
                }
                TranscriptEvent::Error(msg) => {
                    log::error!("[STT] Error: {msg}");
                    let _ = event_app.emit("stt_error", msg);
                }
                TranscriptEvent::Connected => {
                    if connected_at.is_none() {
                        connected_at = Some(Instant::now());
                    }
                    log::info!("[STT] Connected");
                    let _ = event_app.emit("stt_connected", ());
                }
                TranscriptEvent::Disconnected => {
                    log::warn!("[STT] Disconnected");
                    let _ = event_app.emit("stt_disconnected", ());
                }
            }
        }

        log::info!("Transcript event consumer task exited");
    });
}

#[cfg(test)]
mod tests {
    use super::{
        semantic_partial_due, semantic_query, Duration, SEMANTIC_JOIN_WINDOW,
        SEMANTIC_PARTIAL_INTERVAL,
    };

    #[test]
    fn short_fragment_joins_recent_previous() {
        let prev = Some(("That means I can.", Duration::from_secs(2)));
        assert_eq!(semantic_query(prev, "If you."), "That means I can. If you.");
    }

    #[test]
    fn long_or_stale_utterance_stands_alone() {
        let long = "And he said unto him, Yes, Lord, we believe that you can.";
        assert_eq!(semantic_query(Some(("Lord.", Duration::from_secs(1))), long), long);
        let stale = Some(("That means I can.", SEMANTIC_JOIN_WINDOW + Duration::from_secs(1)));
        assert_eq!(semantic_query(stale, "If you."), "If you.");
        assert_eq!(semantic_query(None, "If you."), "If you.");
    }

    const LATER: Option<Duration> = Some(SEMANTIC_PARTIAL_INTERVAL);

    #[test]
    fn first_partial_needs_min_words() {
        assert!(!semantic_partial_due("Hear this church. That", "", None));
        assert!(semantic_partial_due("Hear this church. That means", "", None));
    }

    #[test]
    fn throttled_within_interval() {
        let last = "Hear this church. That means";
        let now = "Hear this church. That means if you can change";
        assert!(!semantic_partial_due(now, last, Some(Duration::from_millis(400))));
        assert!(semantic_partial_due(now, last, LATER));
    }

    #[test]
    fn extension_needs_new_words() {
        let last = "Can change your faith, can change";
        // Same words with the last one filling in, plus one word: not enough.
        assert!(!semantic_partial_due("Can change your faith, can change your", last, LATER));
        assert!(semantic_partial_due(
            "Can change your faith, can change your whole life",
            last,
            LATER
        ));
    }

    #[test]
    fn revision_is_due_after_interval() {
        // The provider rewrote earlier words — a new hypothesis, search again.
        let last = "Jesus went into a preachery house";
        assert!(semantic_partial_due("Jesus went into Peter's house", last, LATER));
    }
}
