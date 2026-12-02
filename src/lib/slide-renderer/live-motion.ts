/**
 * Live slide motion — the entry/text-build animation and slide transition a
 * slide plays when it goes live.
 *
 * The audience output window has always run these (its slide listener builds an
 * animation tracker and cross-fades from a snapshot of the outgoing frame). The
 * operator's in-app Live monitor did not: it drew each live slide in its final
 * state with a hard cut, so entry animations, text builds and transitions never
 * showed there. This module is the shared piece both surfaces now use:
 *   - {@link slideHasEntryAnimation} / {@link buildAnimatedSlideInfo} — what the
 *     tracker needs, extracted verbatim from the output window's slide listener;
 *   - {@link LiveMotion} + {@link beginLiveMotion} / {@link advanceLiveMotion} /
 *     {@link liveMotionRenderOptions} / {@link paintLiveTransition} — the
 *     operator monitor's per-slide motion state, driven by the preview loop.
 *
 * No React/Zustand/Tauri — only canvas primitives, like the rest of the renderer.
 */

import type {
  Slide,
  SlideTextElement,
  SlideTransitionType,
} from "@/types/slide"
import {
  createSlideAnimationTracker,
  isAnimationActive,
  updateAnimationTracker,
  type AnimatedSlideInfo,
  type SlideAnimationTracker,
} from "@/lib/slide-animation"
import {
  snapshotCanvas,
  snapshotSlideElements,
} from "@/lib/broadcast-output/transitions"
import { drawTransitionFrame } from "@/lib/broadcast-output/overlays"
import { getTextLineCount, getTextWordCount } from "./text-drawing"
import { sameAnimatedBackground } from "./predicates"
import type { SlideRenderCaches, SlideRenderOptions } from "./types"

/** True when any element has an entry animation or a text build to play. */
export function slideHasEntryAnimation(slide: Slide): boolean {
  return slide.elements.some(
    (el) =>
      (el.animation?.entry && el.animation.entry.type !== "none") ||
      (el.type === "text" &&
        (el as SlideTextElement).textBuild &&
        (el as SlideTextElement).textBuild!.type !== "none")
  )
}

/**
 * The per-element inputs the animation tracker advances over. Line counts are
 * measured at the given surface size so text-build reveals match the actual
 * wrapped line count on that surface.
 */
export function buildAnimatedSlideInfo(
  slide: Slide,
  measureCtx: CanvasRenderingContext2D,
  width: number,
  height: number
): AnimatedSlideInfo {
  return {
    elements: slide.elements.map((el) => ({
      id: el.id,
      animation: el.animation,
      textBuild:
        el.type === "text" ? (el as SlideTextElement).textBuild : undefined,
      textLineCount:
        el.type === "text"
          ? getTextLineCount(measureCtx, el as SlideTextElement, width, height)
          : undefined,
      textWordCount:
        el.type === "text"
          ? getTextWordCount(el as SlideTextElement)
          : undefined,
    })),
  }
}

/** A running slide transition: the outgoing frame fades/pushes off over the live one. */
export interface LiveTransition {
  type: SlideTransitionType
  duration: number
  startTime: number
}

/**
 * Motion state for one live monitor canvas. Persistent across slides (the
 * component holds it in a ref) so the snapshot canvas is reused, not
 * reallocated per slide.
 */
export interface LiveMotion {
  tracker: SlideAnimationTracker | null
  info: AnimatedSlideInfo | null
  transition: LiveTransition | null
  /** Persistent snapshot of the outgoing frame (created on first transition). */
  prev: HTMLCanvasElement | null
}

export function createLiveMotion(): LiveMotion {
  return { tracker: null, info: null, transition: null, prev: null }
}

export interface BeginLiveMotionInput {
  /** The canvas currently showing the outgoing slide (snapshotted for a transition). */
  canvas: HTMLCanvasElement | null
  /** The slide the canvas is showing now, or null when nothing was live. */
  previous: Slide | null
  width: number
  height: number
  caches: SlideRenderCaches
  now: number
}

/**
 * Start `slide`'s motion: snapshot the outgoing frame when the slide carries a
 * transition (mirroring the output window — elements only when both slides
 * share an animated background, so that background keeps running instead of
 * ghosting), and start its entry/text-build tracker. Call BEFORE the first draw
 * of the new slide, while the canvas still shows the old one.
 */
export function beginLiveMotion(
  motion: LiveMotion,
  slide: Slide,
  input: BeginLiveMotionInput
): void {
  motion.transition = null
  motion.tracker = null
  motion.info = null

  const t = slide.transition
  if (
    t &&
    t.type !== "cut" &&
    t.duration > 0 &&
    input.previous &&
    input.canvas &&
    typeof document !== "undefined"
  ) {
    motion.prev ??= document.createElement("canvas")
    if (sameAnimatedBackground(input.previous.background, slide.background)) {
      snapshotSlideElements(
        motion.prev,
        input.previous,
        input.width,
        input.height,
        input.caches
      )
    } else {
      snapshotCanvas(motion.prev, input.canvas)
    }
    motion.transition = {
      type: t.type,
      duration: t.duration,
      startTime: input.now,
    }
  }

  if (slideHasEntryAnimation(slide) && typeof document !== "undefined") {
    const measuring = document.createElement("canvas")
    measuring.width = input.width
    measuring.height = input.height
    const mCtx = measuring.getContext("2d")
    if (mCtx) {
      motion.info = buildAnimatedSlideInfo(
        slide,
        mCtx,
        input.width,
        input.height
      )
      motion.tracker = createSlideAnimationTracker()
      motion.tracker.startTime = input.now
      // Advance once so the first frame already shows the entry state, not a
      // flash of the finished slide.
      updateAnimationTracker(motion.tracker, motion.info, input.now)
    }
  }
}

/** Advance the entry/text-build tracker to `now` (call once per frame, before drawing). */
export function advanceLiveMotion(motion: LiveMotion, now: number): void {
  if (motion.tracker && motion.info && !motion.tracker.isComplete) {
    updateAnimationTracker(motion.tracker, motion.info, now)
  }
}

/** Whether the motion still needs frames (an entry animation or transition is running). */
export function liveMotionPending(motion: LiveMotion): boolean {
  return isAnimationActive(motion.tracker) || motion.transition !== null
}

/**
 * Render options carrying the tracker's element states while it runs — the same
 * gate the audience compositor uses. Empty once complete (final state).
 */
export function liveMotionRenderOptions(
  motion: LiveMotion
): Pick<SlideRenderOptions, "animationStates" | "textBuildProgress"> {
  const tracker = motion.tracker
  if (!tracker || !isAnimationActive(tracker)) return {}
  return {
    animationStates: tracker.elementStates,
    textBuildProgress: tracker.textBuildProgress,
  }
}

/**
 * Paint the running transition's outgoing frame over the freshly drawn live
 * frame, ending the transition once it completes. No-op when none is running.
 */
export function paintLiveTransition(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  motion: LiveMotion,
  now: number
): void {
  const t = motion.transition
  if (!t) return
  const progress = Math.min((now - t.startTime) / t.duration, 1)
  if (progress >= 1) {
    motion.transition = null
    return
  }
  drawTransitionFrame(ctx, width, height, progress, t.type, motion.prev)
}
