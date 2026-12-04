import { useEffect, type RefObject } from "react"
import { subscribeAnimationTick } from "@/lib/dom/animation-ticker"

/**
 * Redraw an animated preview on the shared thumbnail ticker, but only while
 * its element is on screen.
 *
 * Replaces the per-thumbnail permanent RAF loops: an off-screen (scrolled away,
 * collapsed, or hidden-tab) thumbnail now costs nothing per frame, and the
 * visible ones share one throttled loop. Pass a stable `draw` (a `useCallback`
 * keyed on the content); a new identity re-subscribes. `active` toggles the
 * animation (pass false for static content). Without IntersectionObserver
 * (tests) the element is treated as visible.
 */
export function useVisibleAnimation(
  ref: RefObject<Element | null>,
  active: boolean,
  draw: () => void
): void {
  useEffect(() => {
    const el = ref.current
    if (!active || !el) return
    let stopTick: (() => void) | null = null
    const setVisible = (visible: boolean) => {
      if (visible && !stopTick) stopTick = subscribeAnimationTick(draw)
      else if (!visible && stopTick) {
        stopTick()
        stopTick = null
      }
    }
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true)
      return () => setVisible(false)
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setVisible(entry.isIntersecting)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      setVisible(false)
    }
  }, [ref, active, draw])
}
