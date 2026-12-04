import type { StateCreator } from "zustand"
import type { VerseRenderData } from "@/types"
import type { LiveMedia, LiveWeb } from "@/types/broadcast"
import type { Slide } from "@/types/slide"
import {
  broadcastOutputEvent,
  BROADCAST_EVENTS,
} from "@/services/broadcast-content-gateway"
import { clearedLiveFields } from "@/lib/broadcast/live-reset"
import { requiredLiveFeature } from "@/lib/broadcast/live-gate"
import { resolveVersePages } from "@/lib/broadcast/pagination-commit"
import { can } from "@/stores/entitlements-store"
import { useThemesStore } from "@/stores/themes"
import { toWebContentPayload } from "@/lib/broadcast/web-payload"
import { isSameLiveVideo, liveCueTarget } from "@/lib/live-output/web-cue"
import { readPreviewWebClock } from "@/services/preview-web-clock"
// TEMP media-debug
import { mediaDebug } from "@/services/yt-debug"
import type { BroadcastState, BroadcastSource } from "./types"
import { clearWebOutputs, emitVisibility } from "./internals"
import { notifyTakeBlocked } from "./take-blocked"
import { liveIntercept } from "../live-intercept"

// Monotonic counter stamped onto each presented LiveWeb so re-presenting the
// same video produces a distinct object identity for the preview to remount on.
let webPresentNonce = 0

/**
 * Live/preview content, transports, and audience-screen visibility. Presenting
 * always stages into the `preview*` fields; nothing reaches the audience without
 * an explicit {@link BroadcastState.takeToLive}. The `commit*Live` helpers below
 * are the shared live-push path reused by `takeToLive`.
 */
export type LiveTransportSlice = Pick<
  BroadcastState,
  | "isLive"
  | "liveVerse"
  | "liveVersePages"
  | "liveVersePageIndex"
  | "liveSlide"
  | "liveMedia"
  | "liveWeb"
  | "previewVerse"
  | "previewSlide"
  | "previewMedia"
  | "previewWeb"
  | "previewSource"
  | "previewPending"
  | "mediaTakeNonce"
  | "monitorSyncNonce"
  | "liveWebCue"
  | "mediaTransport"
  | "webTransport"
  | "broadcastSource"
  | "interlinearText"
  | "broadcastMuted"
  | "blackout"
  | "clearForeground"
  | "showLogo"
  | "logoImagePath"
  | "baseBackground"
  | "setLive"
  | "takeToLive"
  | "takeVerseLive"
  | "restoreOutput"
  | "setVisibility"
  | "setLiveVerse"
  | "setLiveSlide"
  | "setLiveMedia"
  | "updateLiveMediaFit"
  | "updateLiveMediaPlayback"
  | "setLiveWeb"
  | "updatePreviewMedia"
  | "updatePreviewWeb"
  | "clearLiveWeb"
  | "syncWebOutput"
  | "followManualSelection"
  | "setInterlinearText"
  | "setBroadcastMuted"
  | "toggleBlackout"
  | "toggleClearForeground"
  | "setLogoImage"
  | "toggleLogo"
  | "setBaseBackground"
  | "sendMediaTransport"
  | "setMediaTransport"
  | "sendWebTransport"
  | "setWebTransport"
  | "syncMonitors"
  | "cueLiveWeb"
  | "nextVersePage"
  | "prevVersePage"
>

export const createLiveTransportSlice: StateCreator<
  BroadcastState,
  [],
  [],
  LiveTransportSlice
> = (set, get) => {
  // ── Live-commit helpers ──
  // These perform the actual push to the live output(s): they set the `live*`
  // fields (clearing the others), reset transports, stamp the broadcast source,
  // and emit to the output windows. The public `setLive*` actions stage into
  // `preview*` instead; these run once the operator takes. Keeping them separate
  // lets `takeToLive` reuse the exact live-push path.
  const commitVerseLive = (
    liveVerse: VerseRenderData | null,
    source?: BroadcastSource
  ) => {
    const s = get()
    const hadWeb = s.liveWeb !== null
    // Paginate long multi-verse blocks so they stay readable (see
    // resolveVersePages): single pages leave `liveVersePages` null and `liveVerse`
    // always points at the current page, so the emit path renders it unchanged.
    const pages = resolveVersePages(
      liveVerse,
      s.outputs,
      useThemesStore.getState().allThemes()
    )
    set({
      ...clearedLiveFields(),
      liveVerse: pages[0] ?? liveVerse,
      liveVersePages: pages.length > 1 ? pages : null,
      broadcastSource: source ?? null,
    })
    if (hadWeb) clearWebOutputs(get().outputs)
    get().syncBroadcastOutput()
  }
  const commitSlideLive = (
    liveSlide: Slide | null,
    source?: BroadcastSource
  ) => {
    const hadWeb = get().liveWeb !== null
    set({
      ...clearedLiveFields(),
      liveSlide,
      broadcastSource: source ?? null,
    })
    if (hadWeb) clearWebOutputs(get().outputs)
    get().syncBroadcastOutput()
  }
  const commitMediaLive = (
    liveMedia: LiveMedia | null,
    source?: BroadcastSource
  ) => {
    const hadWeb = get().liveWeb !== null
    // TEMP media-debug
    mediaDebug("STORE", "commitMediaLive", {
      filePath: liveMedia?.filePath,
      mediaType: liveMedia?.mediaType,
      isLive: get().isLive,
      hadWeb,
      outputs: get().outputs.map((o) => `${o.id}:${o.enabled}`),
    })
    set({
      ...clearedLiveFields(),
      liveMedia,
      broadcastSource: source ?? null,
      // Bump so the live media monitor remounts and re-fires auto-start even when
      // the same clip is re-taken with a new in-point (see mediaTakeNonce).
      mediaTakeNonce: get().mediaTakeNonce + 1,
    })
    if (hadWeb) clearWebOutputs(get().outputs)
    get().syncBroadcastOutput()
  }
  const commitWebLive = (web: LiveWeb | null, source?: BroadcastSource) => {
    // Stamp a fresh nonce so presenting the same video again is a new identity
    // — the operator preview keys its iframe on it and remounts (replays from
    // the start). The audience overlay already reloads on every syncWebOutput.
    const stamped = web ? { ...web, nonce: ++webPresentNonce } : null
    set({
      ...clearedLiveFields(),
      liveWeb: stamped,
      broadcastSource: source ?? null,
    })
    // Resync the canvas layer too: with no verse/slide/media live it emits the
    // idle backdrop, which is what makes each output window pause and unload a
    // previously live video/audio (it would otherwise keep playing, audibly,
    // underneath the YouTube layer that sits above the canvas).
    get().syncBroadcastOutput()
    get().syncWebOutput()
  }

  return {
    isLive: false,
    liveVerse: null,
    liveVersePages: null,
    liveVersePageIndex: 0,
    liveSlide: null,
    liveMedia: null,
    liveWeb: null,
    previewVerse: null,
    previewSlide: null,
    previewMedia: null,
    previewWeb: null,
    previewSource: null,
    previewPending: false,
    mediaTakeNonce: 0,
    monitorSyncNonce: 0,
    liveWebCue: null,
    mediaTransport: null,
    webTransport: null,
    broadcastSource: null,
    interlinearText: null,
    broadcastMuted: false,
    blackout: false,
    clearForeground: false,
    showLogo: false,
    logoImagePath: null,
    baseBackground: null,

    setLive: (isLive) => {
      if (liveIntercept()?.setOnAir(isLive)) return
      set({ isLive })
      if (!isLive) {
        // Going off-air clears any pending stage so the next go-live starts clean.
        set({ previewPending: false })
        if (get().liveWeb) clearWebOutputs(get().outputs)
      }
      get().syncBroadcastOutput()
      if (isLive && get().liveWeb) {
        get().syncWebOutput()
      }
    },
    takeToLive: () => {
      const s = get()
      if (!s.previewPending) return null
      // Following a collaboration host: the take becomes a request to it.
      if (liveIntercept()?.take(s)) return null
      // Scripture-first gating: Free may stage and preview any content but send
      // only a verse to the audience. Enforced here — the single live-push choke
      // point — so no entry path (Take button, Enter, schedule auto-advance,
      // remote control) can bypass it. On a blocked take we commit nothing and
      // leave the item staged, returning the feature the caller should prompt for.
      const feature = requiredLiveFeature(s)
      if (feature && !can(feature)) {
        notifyTakeBlocked(feature)
        return feature
      }
      set({ previewPending: false })
      // Same YouTube video already on air: jump the running players to where
      // the operator cued it in Program preview. A re-take would reload the
      // video on the audience screen (black frame + re-buffer).
      if (isSameLiveVideo(s.previewWeb, s.liveWeb, s.isLive)) {
        const preview = s.previewWeb!
        get().cueLiveWeb(
          liveCueTarget(
            readPreviewWebClock(preview.videoId),
            preview,
            Date.now()
          )
        )
        return null
      }
      if (s.previewWeb) commitWebLive(s.previewWeb, s.previewSource)
      else if (s.previewMedia) commitMediaLive(s.previewMedia, s.previewSource)
      else if (s.previewSlide) commitSlideLive(s.previewSlide, s.previewSource)
      else commitVerseLive(s.previewVerse, s.previewSource)
      return null
    },
    takeVerseLive: (verse, source) => commitVerseLive(verse, source),
    restoreOutput: (o) => {
      const hadWeb = get().liveWeb !== null
      set({
        ...clearedLiveFields(),
        isLive: o.onAir,
        blackout: o.blackout,
        clearForeground: o.clear,
        ...(o.blackout || o.clear ? { showLogo: false } : {}),
        liveVerse: o.verse,
        liveVersePages: o.versePages,
        liveVersePageIndex: o.versePageIndex,
        liveSlide: o.slide,
        liveMedia: o.media,
        liveWeb: o.web,
      })
      if (hadWeb && !o.web) clearWebOutputs(get().outputs)
      get().syncBroadcastOutput()
      if (o.web) get().syncWebOutput()
    },
    setVisibility: ({ blackout, clear }) => {
      const s = get()
      if (blackout !== undefined && blackout !== s.blackout) {
        set(
          blackout
            ? { blackout: true, clearForeground: false, showLogo: false }
            : { blackout: false }
        )
      }
      if (clear !== undefined && clear !== get().clearForeground) {
        set(
          clear
            ? { clearForeground: true, blackout: false, showLogo: false }
            : { clearForeground: false }
        )
      }
      emitVisibility(get)
    },
    setLiveVerse: (verse, source) => {
      // Always stage into the preview (clearing the other preview kinds) so the
      // Program preview shows it. Presenting never touches the audience — the
      // operator pushes the staged item live with takeToLive (play / Enter).
      set({
        previewVerse: verse,
        previewSlide: null,
        previewMedia: null,
        previewWeb: null,
        previewSource: source ?? null,
        previewPending: true,
      })
    },
    setLiveSlide: (slide, source) => {
      set({
        previewSlide: slide,
        previewVerse: null,
        previewMedia: null,
        previewWeb: null,
        previewSource: source ?? null,
        previewPending: true,
      })
    },
    setLiveMedia: (media, source) => {
      set({
        previewMedia: media,
        previewSlide: null,
        previewVerse: null,
        previewWeb: null,
        previewSource: source ?? null,
        previewPending: true,
      })
    },
    updateLiveMediaFit: (fit) => {
      const s = get()
      if (!s.liveMedia) return
      const patch: Partial<BroadcastState> = {
        liveMedia: { ...s.liveMedia, ...fit },
      }
      // Keep the preview mirror in lockstep, but only when it's the same item
      // (i.e. unlocked/follow mode) — never stamp the live item's fit onto a
      // different item staged in the preview.
      if (s.previewMedia && s.previewMedia.filePath === s.liveMedia.filePath) {
        patch.previewMedia = { ...s.previewMedia, ...fit }
      }
      set(patch)
      // Fit-only update: change how the frame is drawn without re-loading the
      // source (so video/audio keep playing from the current position).
      broadcastOutputEvent(get().outputs, BROADCAST_EVENTS.mediaFitUpdate, fit)
    },
    updateLiveMediaPlayback: (playback) => {
      const s = get()
      if (!s.liveMedia) return
      const patch: Partial<BroadcastState> = {
        liveMedia: { ...s.liveMedia, ...playback },
      }
      if (s.previewMedia && s.previewMedia.filePath === s.liveMedia.filePath) {
        patch.previewMedia = { ...s.previewMedia, ...playback }
      }
      set(patch)
      broadcastOutputEvent(
        get().outputs,
        BROADCAST_EVENTS.mediaPlaybackConfigUpdate,
        playback
      )
    },
    setLiveWeb: (web, source) => {
      // Stamp a fresh nonce so re-presenting the same video is a new identity —
      // the operator preview keys its iframe on it and remounts (replays from the
      // start). commitWebLive stamps its own nonce for the live monitor.
      const stagedPreview = web ? { ...web, nonce: ++webPresentNonce } : null
      set({
        previewWeb: stagedPreview,
        previewSlide: null,
        previewVerse: null,
        previewMedia: null,
        previewSource: source ?? null,
        previewPending: true,
      })
    },
    updatePreviewMedia: (
      update: Partial<
        Pick<LiveMedia, "trimStart" | "trimEnd" | "loop" | "endAction">
      >
    ) => {
      const media = get().previewMedia
      if (!media) return
      // Preview-only: the edited cue stays pending until the operator takes it,
      // at which point takeToLive commits this exact object (with its new in-point)
      // to the audience. An empty update just marks the preview pending — e.g. a
      // scrub that should light up Go Live without changing the cue.
      set({ previewMedia: { ...media, ...update }, previewPending: true })
    },
    updatePreviewWeb: (update) => {
      const web = get().previewWeb
      if (!web) return
      // This is deliberately preview-only. The edited cue remains pending until
      // the operator explicitly takes it, at which point takeToLive commits this
      // exact object (including its revised start offset) to the output.
      set({ previewWeb: { ...web, ...update }, previewPending: true })
    },
    clearLiveWeb: () => {
      set({ liveWeb: null, previewWeb: null, webTransport: null })
      clearWebOutputs(get().outputs)
    },
    syncWebOutput: () => {
      const s = get()
      if (!s.liveWeb || !s.isLive) return
      const web = s.liveWeb
      // Web output is YouTube-only. It plays inside each output window (no
      // separate overlay window): push the cue to every ENABLED output and its
      // `OutputWebLayer` mounts and drives the IFrame Player API.
      if (!web.isYouTube || !web.videoId) return
      broadcastOutputEvent(
        s.outputs,
        BROADCAST_EVENTS.webContent,
        toWebContentPayload(web, s.broadcastMuted)
      )
    },
    followManualSelection: () =>
      // Releasing the pin clears the staged preview, so there is nothing left to
      // take: drop previewPending too. Otherwise it stays true with no staged
      // item, leaving Go Live enabled and a later takeToLive committing a null
      // verse over the audience (blanking the live output).
      set({
        previewVerse: null,
        previewSlide: null,
        previewMedia: null,
        previewWeb: null,
        previewSource: null,
        previewPending: false,
        broadcastSource: null,
      }),
    setInterlinearText: (interlinearText) => set({ interlinearText }),
    setBroadcastMuted: (broadcastMuted) => {
      set({ broadcastMuted })
      broadcastOutputEvent(get().outputs, BROADCAST_EVENTS.mute, {
        muted: broadcastMuted,
      })
      const web = get().liveWeb
      if (web?.isYouTube && web.videoId) {
        // The embedded output player follows broadcast:mute above; send an
        // explicit transport mute too so its state is unambiguous.
        get().sendWebTransport("mute", { muted: broadcastMuted })
      }
    },
    // Black / Clear / Logo are mutually exclusive audience-screen states: the
    // screen is in exactly one at a time, so turning one on clears the others.
    // This keeps every key press visible (no hidden state under a higher layer);
    // pressing the active one again returns to normal.
    toggleBlackout: () => {
      const on = !get().blackout
      if (liveIntercept()?.visibility({ blackout: on })) return
      set(
        on
          ? { blackout: true, clearForeground: false, showLogo: false }
          : { blackout: false }
      )
      emitVisibility(get)
    },
    toggleClearForeground: () => {
      const on = !get().clearForeground
      if (liveIntercept()?.visibility({ clear: on })) return
      set(
        on
          ? { clearForeground: true, blackout: false, showLogo: false }
          : { clearForeground: false }
      )
      emitVisibility(get)
    },
    setLogoImage: (logoImagePath) => {
      set({ logoImagePath })
      // Drop the holding logo if its image was cleared.
      if (!logoImagePath && get().showLogo) set({ showLogo: false })
      emitVisibility(get)
    },
    toggleLogo: () => {
      // A logo with no configured image would just be a black holding screen —
      // ignore until one is set (the UI also disables the control).
      if (!get().showLogo && !get().logoImagePath) return
      const on = !get().showLogo
      set(
        on
          ? { showLogo: true, blackout: false, clearForeground: false }
          : { showLogo: false }
      )
      emitVisibility(get)
    },
    setBaseBackground: (baseBackground) => {
      set({ baseBackground })
      // Re-sync so every output receives the new base background immediately.
      get().syncBroadcastOutput()
    },
    sendMediaTransport: (action, position) => {
      mediaDebug("TO-OUTPUT", `send ${action}`, { position }) // TEMP media-debug
      broadcastOutputEvent(get().outputs, BROADCAST_EVENTS.mediaTransport, {
        action,
        position,
      })
    },
    setMediaTransport: (mediaTransport) => set({ mediaTransport }),
    sendWebTransport: (action, opts) => {
      // Routed to the output windows: the embedded YouTube player (OutputWebLayer)
      // now lives inside each output, not in a separate overlay window.
      broadcastOutputEvent(get().outputs, BROADCAST_EVENTS.webTransport, {
        action,
        position: opts?.position,
        muted: opts?.muted,
      })
    },
    setWebTransport: (webTransport) => set({ webTransport }),
    // Local-only: the output is the clock and is never moved by a sync. The
    // monitors snap to its last echo, projected to now (see playback-sync).
    syncMonitors: () => set({ monitorSyncNonce: get().monitorSyncNonce + 1 }),
    cueLiveWeb: (target) => {
      const s = get()
      if (!s.liveWeb) return
      s.sendWebTransport("seek", { position: target.position })
      s.sendWebTransport(target.playing ? "play" : "pause")
      set({
        liveWebCue: { ...target, nonce: (s.liveWebCue?.nonce ?? 0) + 1 },
        // The preview's cue has now reached air, so nothing is left to take.
        ...(isSameLiveVideo(s.previewWeb, s.liveWeb, s.isLive)
          ? { previewPending: false }
          : {}),
      })
    },
    nextVersePage: () => {
      const s = get()
      if (!s.liveVersePages) return false
      const next = s.liveVersePageIndex + 1
      if (next >= s.liveVersePages.length) return false
      set({ liveVersePageIndex: next, liveVerse: s.liveVersePages[next] })
      get().syncBroadcastOutput()
      return true
    },
    prevVersePage: () => {
      const s = get()
      if (!s.liveVersePages) return false
      const prev = s.liveVersePageIndex - 1
      if (prev < 0) return false
      set({ liveVersePageIndex: prev, liveVerse: s.liveVersePages[prev] })
      get().syncBroadcastOutput()
      return true
    },
  }
}
