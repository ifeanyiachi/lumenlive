import { useEffect, useRef } from "react"
import type { ClockSample } from "@/lib/live-output/playback-sync"
import { registerPreviewWebClock } from "@/services/preview-web-clock"

/**
 * Register the Program preview as the clock source for `videoId` while
 * `enabled` (see services/preview-web-clock). `read` goes through a ref so
 * callers can pass an inline closure without re-registering every render.
 */
export function usePreviewWebClockSource(
  videoId: string | undefined,
  enabled: boolean,
  read: () => ClockSample | null
): void {
  const readRef = useRef(read)
  useEffect(() => {
    readRef.current = read
  })
  useEffect(() => {
    if (!enabled || !videoId) return
    return registerPreviewWebClock({
      videoId,
      read: () => readRef.current(),
    })
  }, [videoId, enabled])
}
