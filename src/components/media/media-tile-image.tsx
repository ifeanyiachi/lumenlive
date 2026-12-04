import { memo, useState } from "react"
import { FilmIcon, ImageIcon, MusicIcon, PlayIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { safeFileSrc } from "@/lib/media/safe-file-src"
import { tileImage } from "@/lib/media/thumbnails"
import { invalidateThumbnail } from "@/stores/media-thumbnails"
import type { MediaAsset } from "@/types/media"

/**
 * The picture inside a media tile (library grid, quick-add tab, picker): the
 * cached thumbnail when there is one, else the original image, else a type
 * icon. Never mounts a `<video>` — a video shows its grabbed frame (or the film
 * icon until the background thumbnailer reaches it) with a play badge.
 *
 * Images load lazily and decode off the main thread. If a cached thumbnail
 * fails to load (the cache file is gone), it is invalidated so it regenerates;
 * if the original fails, the icon is shown.
 */
export const MediaTileImage = memo(function MediaTileImage({
  asset,
  iconClassName = "size-8",
  badgeSize = "md",
}: {
  asset: MediaAsset
  /** Size classes for the placeholder icon. */
  iconClassName?: string
  badgeSize?: "sm" | "md"
}) {
  const image = tileImage(asset, safeFileSrc)
  // Remember which src failed, so a new src (regenerated thumbnail) retries.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = image && image.src !== failedSrc

  return (
    <>
      {showImage ? (
        // draggable={false}: a native image drag would fire pointercancel and
        // abort the app's pointer-based drag before it starts.
        <img
          src={image.src}
          alt={asset.name}
          draggable={false}
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
          onError={() => {
            setFailedSrc(image.src)
            if (image.cached) invalidateThumbnail(asset.id)
          }}
        />
      ) : (
        <div className="flex size-full items-center justify-center">
          {asset.type === "video" ? (
            <FilmIcon
              className={cn(iconClassName, "text-muted-foreground/40")}
            />
          ) : asset.type === "audio" ? (
            <MusicIcon
              className={cn(iconClassName, "text-muted-foreground/40")}
            />
          ) : (
            <ImageIcon
              className={cn(iconClassName, "text-muted-foreground/40")}
            />
          )}
        </div>
      )}
      {asset.type === "video" && (
        <span
          className={cn(
            "absolute flex items-center justify-center rounded-full bg-sunken/60 text-foreground shadow-sm",
            badgeSize === "md"
              ? "top-1.5 right-1.5 size-5"
              : "top-1 right-1 size-4"
          )}
        >
          <PlayIcon
            className={cn(
              "ml-px fill-current",
              badgeSize === "md" ? "size-2.5" : "size-2"
            )}
          />
        </span>
      )}
    </>
  )
})
