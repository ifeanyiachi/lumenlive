import * as collab from "@/lib/collab"
import type { FileKey } from "@/lib/collab/media"
import * as gateway from "@/services/collab-gateway"
import type { CollabFileEvent, MediaSyncState } from "@/types/collab-session"
import type { MediaAsset } from "@/types/media"
import type { MediaScheduleItem, ServiceSchedule } from "@/types/schedule"
import type { ScheduleOp } from "@/types/schedule-ops"

import {
  resetMediaStatus,
  setMediaStatus,
  useCollabMediaStore,
} from "../collab-media-store"
import { useMediaStore } from "../media-store"

/**
 * Media sync between this machine and its peer(s), as host or collaborator:
 * fetching files this machine can't play, and serving ours when asked. The
 * bytes move in Rust (`crates/collab/src/transfer.rs`); this module decides
 * what to fetch, from whom, and what to serve (`lib/collab/media`).
 *
 * Two kinds of file: a media item's file, by media asset id (it becomes a
 * library asset under that id, so the item plays unchanged), and a file baked
 * into a slide or theme, by the path the *peer* knows it under (the caller
 * re-points the slide at the received copy, see `resources-sync`).
 *
 * A fetch can have several possible sources — on the host, any connected
 * collaborator might have a file nobody said who added. They're asked in
 * turn; one that doesn't have it says so and the next is asked. A source is
 * never asked twice for the same file in a session (until it reconnects),
 * and nothing is fetched that already exists on this machine.
 */

export interface MediaSyncDeps {
  /** The local file to serve for `key`, or null to refuse. */
  servable: (key: FileKey) => string | null
  /** Largest file to accept, in bytes. */
  limitBytes: () => number
}

/** A source: a collaborator's connection, or `null` for the host. */
type Source = string | null

interface Job {
  key: FileKey
  label: string
  mediaType?: MediaScheduleItem["cachedMediaType"]
  /** Sources still to ask, in order. */
  queue: Source[]
  current: Source | undefined
  transferId: string | null
  /** Why the last source couldn't help. */
  lastFailure: MediaSyncState
  onDone?: (path: string) => void
  onFail?: (state: MediaSyncState) => void
}

let deps: MediaSyncDeps | null = null
/** By status key. */
const jobs = new Map<string, Job>()
/** transferId → status key. */
const byTransfer = new Map<string, string>()
/** Status key → sources already asked. */
const tried = new Map<string, Set<string>>()
/** The peer's path → where the file landed here. */
const received = new Map<string, string>()

const sourceId = (s: Source) => s ?? "host"

function libraryAsset(assetId: string): MediaAsset | undefined {
  return useMediaStore.getState().assets.find((a) => a.id === assetId)
}

function untried(sk: string, sources: readonly Source[]): Source[] {
  const done = tried.get(sk)
  return sources.filter((s) => !done?.has(sourceId(s)))
}

/** Files received from the peer, by the peer's path. */
export function receivedPaths(): Map<string, string> {
  return new Map(received)
}

function setState(sk: string, state: MediaSyncState, size?: number) {
  const prev = useCollabMediaStore.getState().status[sk]
  setMediaStatus(sk, {
    state,
    received:
      state === "ready" ? (size ?? prev?.size ?? 0) : (prev?.received ?? 0),
    size: size ?? prev?.size ?? 0,
  })
}

/** Ask the next source, or give up. */
function next(sk: string) {
  const job = jobs.get(sk)
  if (!job || !deps) return
  if (job.transferId) byTransfer.delete(job.transferId)
  const source = job.queue.shift()
  if (source === undefined) {
    jobs.delete(sk)
    setState(sk, job.lastFailure)
    job.onFail?.(job.lastFailure)
    return
  }
  const asked = tried.get(sk) ?? new Set<string>()
  asked.add(sourceId(source))
  tried.set(sk, asked)
  const transferId = crypto.randomUUID()
  job.current = source
  job.transferId = transferId
  byTransfer.set(transferId, sk)
  setState(sk, "waiting")
  void gateway
    .requestFile(source, transferId, collab.fileKeyWire(job.key))
    .then(
      (sent) => {
        if (!sent && job.transferId === transferId) next(sk)
      },
      () => {
        if (job.transferId === transferId) next(sk)
      }
    )
}

/**
 * Fetch a file unless it's here or already coming. `localPath` is where this
 * machine would already have it (a media item's own path, a slide file's
 * path): if that file exists, there's nothing to do.
 */
export function ensureFile(
  key: FileKey,
  sources: readonly Source[],
  opts: {
    label: string
    mediaType?: MediaScheduleItem["cachedMediaType"]
    localPath?: string
    onDone?: (path: string) => void
    onFail?: (state: MediaSyncState) => void
  }
) {
  if (!deps) return
  if (key.kind === "asset" && libraryAsset(key.mediaAssetId)) return
  const sk = collab.statusKey(key)
  const fresh = untried(sk, sources)
  const running = jobs.get(sk)
  if (running) {
    // A new possible source (a collaborator who just joined) joins the queue.
    for (const s of fresh) if (!running.queue.includes(s)) running.queue.push(s)
    return
  }
  const status = useCollabMediaStore.getState().status[sk]
  if (status?.state === "ready" || status?.state === "too-large") return
  if (fresh.length === 0) return
  const job: Job = {
    key,
    label: opts.label,
    mediaType: opts.mediaType,
    queue: [...fresh],
    current: undefined,
    transferId: null,
    lastFailure: "unavailable",
    onDone: opts.onDone,
    onFail: opts.onFail,
  }
  jobs.set(sk, job)
  const localPath =
    opts.localPath ?? (key.kind === "path" ? key.path : undefined)
  if (!localPath) {
    next(sk)
    return
  }
  void gateway.pathsExist([localPath]).then(
    ([exists]) => {
      if (jobs.get(sk) !== job) return
      if (exists) {
        // Already here (e.g. a shared network drive): nothing to fetch.
        jobs.delete(sk)
        return
      }
      next(sk)
    },
    () => jobs.get(sk) === job && next(sk)
  )
}

/** Fetch a media item's file from any of `sources`. */
export function ensureMedia(
  item: MediaScheduleItem,
  sources: readonly Source[]
) {
  ensureFile({ kind: "asset", mediaAssetId: item.mediaAssetId }, sources, {
    label: item.label,
    mediaType: item.cachedMediaType,
    localPath: item.cachedFilePath,
  })
}

/** Fetch the media items an applied op added (from the collaborator who sent it). */
export function ensureMediaForOp(
  op: ScheduleOp,
  schedules: readonly ServiceSchedule[],
  connId: string
) {
  for (const item of collab.mediaItemsInOp(op, schedules)) {
    ensureMedia(item, [connId])
  }
}

/** Fetch every media item of `schedule` this machine lacks, from `sources`. */
export function ensureScheduleMedia(
  schedule: ServiceSchedule | null | undefined,
  sources: readonly Source[]
) {
  for (const item of collab.mediaItems(schedule)) ensureMedia(item, sources)
}

function finish(sk: string, path: string, size: number) {
  const job = jobs.get(sk)
  if (!job) return
  jobs.delete(sk)
  if (job.transferId) byTransfer.delete(job.transferId)
  if (job.key.kind === "asset") {
    if (!libraryAsset(job.key.mediaAssetId)) {
      useMediaStore.getState().addAssets([
        {
          id: job.key.mediaAssetId,
          name: job.label,
          type: job.mediaType ?? "video",
          filePath: path,
          fileSize: size,
          tags: ["collaboration"],
          addedAt: Date.now(),
        },
      ])
    }
  } else if (job.key.kind === "path") {
    received.set(job.key.path, path)
  }
  setState(sk, "ready", size)
  job.onDone?.(path)
}

function jobFor(transferId: string, connId: string | null) {
  const sk = byTransfer.get(transferId)
  const job = sk ? jobs.get(sk) : undefined
  return sk && job && job.current === connId ? { sk, job } : null
}

async function handle({ connId, event }: CollabFileEvent) {
  if (!deps) return
  switch (event.kind) {
    case "request": {
      const key = collab.parseFileKey(event.key)
      const path = key ? deps.servable(key) : null
      if (path) {
        await gateway
          .serveFile(connId, event.transferId, path)
          .catch(() => false)
      } else {
        await gateway
          .denyFile(connId, event.transferId, "not-shared")
          .catch(() => false)
      }
      return
    }
    case "offer": {
      const found = jobFor(event.transferId, connId)
      if (!found) {
        await gateway.cancelFile(event.transferId).catch(() => {})
        return
      }
      const { sk, job } = found
      if (event.size > deps.limitBytes()) {
        // Too large from anyone: don't go on asking.
        jobs.delete(sk)
        byTransfer.delete(event.transferId)
        setMediaStatus(sk, {
          state: "too-large",
          received: 0,
          size: event.size,
        })
        job.onFail?.("too-large")
        return
      }
      setMediaStatus(sk, { state: "syncing", received: 0, size: event.size })
      try {
        const already = await gateway.acceptFile(
          connId,
          event.transferId,
          event.hash,
          event.size,
          collab.mediaExt(event.name, job.mediaType)
        )
        if (already) finish(sk, already, event.size)
      } catch {
        job.lastFailure = "failed"
        next(sk)
      }
      return
    }
    case "progress": {
      const sk = byTransfer.get(event.transferId)
      if (sk && jobs.has(sk)) {
        setMediaStatus(sk, {
          state: "syncing",
          received: event.received,
          size: event.size,
        })
      }
      return
    }
    case "done": {
      const sk = byTransfer.get(event.transferId)
      if (!sk) return
      finish(
        sk,
        event.path,
        useCollabMediaStore.getState().status[sk]?.size ?? 0
      )
      return
    }
    case "unavailable":
    case "failed": {
      const found = jobFor(event.transferId, connId)
      if (!found) return
      if (event.kind === "failed") found.job.lastFailure = "failed"
      next(found.sk)
      return
    }
  }
}

/**
 * A peer left: its transfers move on to the next source, and it may be asked
 * again once it's back (a collaborator reconnecting to the host).
 */
export function peerGone(connId: string | null) {
  for (const asked of tried.values()) asked.delete(sourceId(connId))
  for (const [sk, job] of jobs) {
    if (job.current === connId) {
      job.lastFailure = "failed"
      next(sk)
    }
  }
}

/** Start media sync for a session. Returns the teardown. */
export function startMediaSync(nextDeps: MediaSyncDeps): () => void {
  deps = nextDeps
  let stopped = false
  let unlisten: (() => void) | null = null
  void gateway
    .onFileEvent((e) => void handle(e))
    .then((off) => {
      if (stopped) off()
      else unlisten = off
    })
  return () => {
    stopped = true
    unlisten?.()
    for (const id of byTransfer.keys()) {
      void gateway.cancelFile(id).catch(() => {})
    }
    jobs.clear()
    byTransfer.clear()
    tried.clear()
    received.clear()
    deps = null
    resetMediaStatus()
  }
}
