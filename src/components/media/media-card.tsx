import { memo } from "react"
import { cn } from "@/lib/utils"
import { CheckIcon, FolderIcon } from "lucide-react"
import { formatBytes, formatDuration, formatNumber } from "@/lib/i18n/format"
import { dragSelection } from "@/lib/media/drag-selection"
import { useDragSource } from "@/stores/drag-store"
import { useMediaStore } from "@/stores/media-store"
import { MediaTileImage } from "@/components/media/media-tile-image"
import type { MediaAsset } from "@/types/media"

/**
 * A library grid tile. `memo`'d: the grid passes only the asset, booleans, a
 * count and identity-stable `(id, shiftKey)` handlers, so a click or checkbox
 * toggle re-renders the one or two tiles whose state changed, not all N. The
 * drag payload is resolved from the store when a drag starts, never per render.
 */
export const MediaCard = memo(function MediaCard({
  asset,
  selected,
  checked,
  collectionCount = 0,
  draggable = false,
  onSelect,
  onToggleCheck,
}: {
  asset: MediaAsset
  selected: boolean
  checked: boolean
  collectionCount?: number
  /** Drag the asset (or the whole checked set it belongs to) onto the schedule. */
  draggable?: boolean
  onSelect: (assetId: string, shiftKey: boolean) => void
  onToggleCheck: (assetId: string, shiftKey: boolean) => void
}) {
  const dragSource = useDragSource()
  const dragHandlers = draggable
    ? dragSource(() => {
        const { assets, checkedIds } = useMediaStore.getState()
        const dragAssets = dragSelection(assets, checkedIds, asset.id)
        return {
          payload: { kind: "media" as const, assets: dragAssets },
          label:
            dragAssets.length > 1 ? `${dragAssets.length} media` : asset.name,
        }
      })
    : undefined

  return (
    <button
      type="button"
      onClick={(e) => onSelect(asset.id, e.shiftKey)}
      {...dragHandlers}
      className={cn(
        // Off-screen tiles skip layout/paint in large libraries; `auto` keeps
        // each tile's measured height once it has been on screen.
        "group relative flex flex-col overflow-hidden rounded-lg border bg-card text-left transition-colors [contain-intrinsic-size:auto_150px] [content-visibility:auto]",
        selected
          ? "border-primary/50 bg-primary/5 ring-1 ring-primary/30"
          : "border-border hover:border-border/80 hover:bg-accent/50"
      )}
    >
      {/* Checkbox */}
      <div
        role="checkbox"
        aria-checked={checked}
        onClick={(e) => {
          e.stopPropagation()
          onToggleCheck(asset.id, e.shiftKey)
        }}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.stopPropagation()
            onToggleCheck(asset.id, e.shiftKey)
          }
        }}
        tabIndex={0}
        className={cn(
          "absolute top-1.5 left-1.5 z-10 flex size-5 items-center justify-center rounded border transition-all",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-foreground/60 bg-sunken/30 text-transparent opacity-0 group-hover:opacity-100"
        )}
      >
        <CheckIcon className="size-3" strokeWidth={3} />
      </div>

      <div className="relative aspect-video w-full overflow-hidden bg-muted">
        <MediaTileImage asset={asset} />
        {(asset.type === "video" || asset.type === "audio") &&
          asset.duration != null && (
            <span className="absolute right-1 bottom-1 rounded bg-sunken/70 px-1.5 py-0.5 text-[0.625rem] font-medium text-foreground">
              {formatDuration(asset.duration)}
            </span>
          )}
        {collectionCount > 0 && (
          <span className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded bg-sunken/70 px-1.5 py-0.5 text-[0.625rem] font-medium text-foreground">
            <FolderIcon className="size-2.5" />
            {formatNumber(collectionCount)}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-0.5 p-2">
        <span className="truncate text-xs font-medium text-foreground">
          {asset.name}
        </span>
        <span className="text-[0.625rem] text-muted-foreground">
          {formatBytes(asset.fileSize)}
        </span>
      </div>
    </button>
  )
})
