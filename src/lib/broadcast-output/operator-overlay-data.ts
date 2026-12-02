import type {
  ActiveAlert,
  AlertTemplate,
  ActiveCountdown,
  CountdownTimer,
} from "@/types/alert"
import type { BroadcastProp } from "@/types/broadcast"
import type { Theme } from "@/types/theme"
import { resolveAlertTheme, resolveCountdownTheme } from "@/lib/theme/resolve"
import { hasContinuousMotion } from "@/lib/slide-renderer/predicates"
import { slideVideoSources } from "@/lib/slide-renderer/videos"
import {
  drawPropsOverlay,
  drawAlertOverlay,
  drawCountdownOverlay,
} from "./overlays"

/**
 * Operator-side assembly of the overlay layer (D2). The audience output builds
 * the very same three inputs — active props (via `syncProps`), `{ alert,
 * template }` alert entries, and `{ countdown, timer, theme }` countdown entries
 * — from its stores and hands them to the canvas painters in
 * `lib/broadcast-output/overlays`. The operator "Live display" mirror used to
 * re-derive and re-paint all of that in parallel DOM (its own marquee timing,
 * its own bar geometry), which drifted from the audience by construction.
 *
 * These pure functions reproduce the audience's exact assembly so the operator
 * preview can drive the *same painters* over the *same data* — one source of
 * truth, no second implementation to keep in sync. Each mirrors an emit-side
 * expression: {@link activeOverlayProps} == `syncProps`' `props.filter(active)`;
 * {@link activeAlertEntries} == the accumulated `{ alert, template }` from each
 * `alert` event; {@link activeCountdownEntries} == `resyncOutputs`' item build
 * (both using the shared {@link resolveCountdownTheme}).
 */

/** One active alert joined to its template (and the theme it paints with). */
export interface AlertEntry {
  alert: ActiveAlert
  template: AlertTemplate
  theme?: Theme
}

/** One active countdown joined to its timer (and the theme it paints with). */
export interface CountdownEntry {
  countdown: ActiveCountdown
  timer: CountdownTimer
  theme?: Theme
}

/** State snapshot the operator overlay draws from (read from the live stores). */
export interface OperatorOverlayState {
  props: BroadcastProp[]
  activeAlerts: ActiveAlert[]
  alertTemplates: AlertTemplate[]
  activeCountdowns: ActiveCountdown[]
  timers: CountdownTimer[]
  themes: Theme[]
}

/** Only active props reach the audience (see `syncProps`); mirror that here. */
export function activeOverlayProps(props: BroadcastProp[]): BroadcastProp[] {
  return props.filter((p) => p.active)
}

/**
 * Join each active alert to its template + resolved theme, dropping any whose
 * template is gone. The theme resolves by the same {@link resolveAlertTheme}
 * rule the alert store uses when it emits to the audience.
 */
export function activeAlertEntries(
  activeAlerts: ActiveAlert[],
  templates: AlertTemplate[],
  themes: Theme[]
): AlertEntry[] {
  const entries: AlertEntry[] = []
  for (const alert of activeAlerts) {
    const template = templates.find((t) => t.id === alert.templateId)
    if (template) {
      entries.push({
        alert,
        template,
        theme: resolveAlertTheme(template, themes),
      })
    }
  }
  return entries
}

/** Join each active countdown to its timer + resolved theme, dropping orphans. */
export function activeCountdownEntries(
  activeCountdowns: ActiveCountdown[],
  timers: CountdownTimer[],
  themes: Theme[]
): CountdownEntry[] {
  const entries: CountdownEntry[] = []
  for (const countdown of activeCountdowns) {
    const timer = timers.find((t) => t.id === countdown.timerId)
    if (timer) {
      entries.push({
        countdown,
        timer,
        theme: resolveCountdownTheme(timer, themes),
      })
    }
  }
  return entries
}

/**
 * Whether the overlay layer needs a per-frame RAF: a marquee scrolls every
 * frame, a live countdown ticks/flashes, and an alert/countdown theme plays a
 * video or otherwise moves on its own (`hasThemeMotion`: a video, animated
 * background, scrolling text or timer — see {@link overlayThemesNeedAnimation}).
 * Static text/image props and alert bars are time-independent, so with none of
 * these a single draw suffices.
 */
export function overlaysNeedAnimation(
  props: BroadcastProp[],
  countdownCount: number,
  hasThemeMotion = false
): boolean {
  return (
    hasThemeMotion ||
    countdownCount > 0 ||
    props.some((p) => p.type === "marquee")
  )
}

/**
 * Whether any live alert/countdown theme needs per-frame redraws: it plays a
 * video, or has continuous motion (animated background, scrolling text, timer).
 * An alert is otherwise drawn once, so without this its motion freezes. Shared
 * by the operator mirror and the audience output so both keep the same loop.
 */
export function overlayThemesNeedAnimation(themes: readonly Theme[]): boolean {
  return (
    slideVideoSources(...themes).length > 0 ||
    themes.some((t) => hasContinuousMotion(t))
  )
}

/**
 * Paint the operator overlay layer — the exact three painters, in the exact
 * order, that the audience compositor's `paintOverlays` runs with a null layer
 * filter (props → alerts → countdowns). `imageCache` is keyed by the raw
 * `imageUrl` the painters look up (image props, and the image elements and
 * backgrounds of alert/countdown themes) and `videoCache` by raw `videoUrl` (their
 * videos); `now` is epoch ms (marquee scroll + countdown clock) and `frameTime`
 * the monotonic frame clock themed overlays' animated backgrounds advance on. Keeping this a single lib function means the operator draw
 * path is testable and provably parallel to the audience's.
 */
export function drawOperatorOverlays(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: OperatorOverlayState,
  imageCache: Map<string, HTMLImageElement>,
  now: number,
  videoCache?: Map<string, HTMLVideoElement>,
  frameTime?: number
): void {
  drawPropsOverlay(ctx, w, h, activeOverlayProps(state.props), imageCache, now)
  drawAlertOverlay(
    ctx,
    w,
    h,
    activeAlertEntries(state.activeAlerts, state.alertTemplates, state.themes),
    imageCache,
    videoCache,
    frameTime
  )
  drawCountdownOverlay(
    ctx,
    w,
    h,
    activeCountdownEntries(state.activeCountdowns, state.timers, state.themes),
    now,
    imageCache,
    videoCache,
    frameTime
  )
}

/**
 * The distinct themes the active alerts and countdowns paint with — what the
 * operator overlay must preload images for. Resolved by the same rules as
 * {@link activeAlertEntries} / {@link activeCountdownEntries}, so it can never
 * name a theme the painters won't draw (or miss one they will).
 */
export function activeOverlayThemes(
  state: Pick<
    OperatorOverlayState,
    "activeAlerts" | "alertTemplates" | "activeCountdowns" | "timers" | "themes"
  >
): Theme[] {
  const seen = new Set<Theme>()
  for (const e of activeAlertEntries(
    state.activeAlerts,
    state.alertTemplates,
    state.themes
  ))
    if (e.theme) seen.add(e.theme)
  for (const e of activeCountdownEntries(
    state.activeCountdowns,
    state.timers,
    state.themes
  ))
    if (e.theme) seen.add(e.theme)
  return [...seen]
}
