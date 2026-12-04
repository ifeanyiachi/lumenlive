import {
  hiddenVideoOwners,
  releaseUnusedVideos,
  syncVideoPlayback,
} from "@/lib/slide-renderer/videos"

/** Unused background videos kept warm for quick back-stepping. */
const SPARE_VIDEOS = 4
import type { OutputRuntime } from "./runtime"

type PlaybackRuntime = Pick<
  OutputRuntime,
  | "blackoutRef"
  | "showLogoRef"
  | "clearForegroundRef"
  | "activeMode"
  | "latestSlide"
  | "videoCacheRef"
  | "videoUsageRef"
>

/**
 * Re-derive which video groups the output frame can show and pause/resume the
 * cached videos to match (see `hiddenVideoOwners`). Call after anything that
 * changes what is used (slide, base backdrop, overlays) or what is visible
 * (Black / Logo / Clear, a transparent slide revealing the backdrop). Held
 * videos keep their position, so lifting Black resumes them where they stopped.
 * Videos no owner uses any more are released beyond a few spares.
 */
export function refreshVideoPlayback(rt: PlaybackRuntime): void {
  const usage = rt.videoUsageRef.current
  usage.setHidden(
    hiddenVideoOwners({
      blackout: rt.blackoutRef.current,
      logo: rt.showLogoRef.current,
      clear: rt.clearForegroundRef.current,
      baseBehindContent:
        rt.activeMode.current === "slide" &&
        rt.latestSlide.current?.slide.background.type === "transparent",
    })
  )
  syncVideoPlayback(rt.videoCacheRef.current, usage)
  releaseUnusedVideos(rt.videoCacheRef.current, usage.inUse(), SPARE_VIDEOS)
}
