import { memo } from "react"
import { useTranslation } from "react-i18next"
import {
  TrashIcon,
  PlayIcon,
  SettingsIcon,
  PencilIcon,
  GripVerticalIcon,
  ChevronRightIcon,
  LayersIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { useScheduleStore } from "@/stores/schedule-store"
import { cn } from "@/lib/utils"
import type { RowDeck } from "@/lib/schedule-row-deck"
import { TYPE_ICONS } from "@/components/schedule/schedule-utils"
import { SlideStrip } from "@/components/schedule/slide-strip"
import { ScheduleItemThumbnail } from "@/components/schedule/schedule-item-thumbnail"
import { ItemPresence } from "@/components/collab/item-presence"
import { MediaSyncBadge } from "@/components/collab/media-sync-badge"
import type {
  ScheduleItem,
  ScriptureScheduleItem,
  LexiconScheduleItem,
} from "@/types/schedule"

/**
 * Schedule rows (list view) and cells (thumbnail view), split out of
 * `ScheduleAllTab` as `memo`'d leaves so a schedule change re-renders only the
 * rows whose props changed — not all N.
 *
 * To keep the memo holding, every prop is a primitive, a store-owned object
 * whose identity only changes when that item changes (`item`), an
 * identity-stable deck (`resolveRowDeck`), or the parent's stable `actions`.
 * Row-level handlers read the store through `getState()` rather than closing
 * over parent state. Only the active row receives `activeSlideIndex`, so
 * stepping through a deck re-renders one row.
 */

/** Parent-owned handlers; the object must be identity-stable across renders. */
export interface ScheduleRowActions {
  startDrag: (e: React.PointerEvent, index: number) => void
  toggleExpanded: (itemId: string) => void
  editProperties: (item: ScheduleItem) => void
  editScripture: (item: ScriptureScheduleItem) => void
  editLexicon: (item: LexiconScheduleItem) => void
}

export interface ScheduleRowProps {
  item: ScheduleItem
  index: number
  scheduleId: string | null
  deck: RowDeck | undefined
  baseSlideIndex: number
  isActive: boolean
  isSelected: boolean
  isHighlighted: boolean
  isExpanded: boolean
  /** The store's `activeSlideIndex` on the active row; `null` on all others. */
  activeSlideIndex: number | null
  /** Internal reorder target. */
  isDragOver: boolean
  isDragging: boolean
  /** Quick-add drop indicator before this row / after it (last row only). */
  dropBefore: boolean
  dropAfter: boolean
  actions: ScheduleRowActions
}

function selectRow(item: ScheduleItem, index: number) {
  const store = useScheduleStore.getState()
  store.setSelectedItem(item.id)
  if (item.type !== "header") void store.goToItem(index)
}

function presentRowLive(item: ScheduleItem, index: number) {
  if (item.type !== "header")
    void useScheduleStore.getState().presentLive(index)
}

/** The row's expanded slide strip; shared by the list and grid views. */
function RowSlideStrip({
  item,
  index,
  deck,
  isActive,
  activeSlideIndex,
  baseSlideIndex,
}: Pick<
  ScheduleRowProps,
  "item" | "index" | "isActive" | "activeSlideIndex" | "baseSlideIndex"
> & { deck: RowDeck }) {
  return (
    <SlideStrip
      slides={deck.slides}
      verses={deck.verses}
      activeIndex={isActive ? (activeSlideIndex ?? baseSlideIndex) : -1}
      onSlideClick={(slideIdx) => {
        const store = useScheduleStore.getState()
        if (!isActive) void store.goToItem(index)
        useScheduleStore.setState({ activeSlideIndex: slideIdx })
        void store.presentItem(item)
      }}
      onSlideDoubleClick={(slideIdx) =>
        void useScheduleStore.getState().presentItemSlideLive(index, slideIdx)
      }
    />
  )
}

/**
 * Send-to-live, remove, and edit buttons. `confirmDeckSize`, when set, asks
 * before removing a multi-slide item (the list view does; the grid never did).
 */
function RowActionButtons({
  item,
  index,
  scheduleId,
  actions,
  buttonClassName,
  confirmDeckSize,
}: {
  item: ScheduleItem
  index: number
  scheduleId: string | null
  actions: ScheduleRowActions
  buttonClassName: string
  confirmDeckSize?: number
}) {
  const { t } = useTranslation("schedule")
  return (
    <>
      {item.type !== "header" && (
        <Button
          variant="ghost"
          size="icon-sm"
          className={buttonClassName}
          onClick={(e) => {
            e.stopPropagation()
            presentRowLive(item, index)
          }}
          title={t("all.sendToLive")}
        >
          <PlayIcon className="size-3" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        className={buttonClassName}
        onClick={(e) => {
          e.stopPropagation()
          if (!scheduleId) return
          if (
            confirmDeckSize !== undefined &&
            !window.confirm(
              `Remove "${item.label}" (${confirmDeckSize} slides) from schedule?`
            )
          )
            return
          useScheduleStore.getState().removeItem(scheduleId, item.id)
          toast(t("toast.itemRemoved"))
        }}
        title={t("actions.remove")}
      >
        <TrashIcon className="size-3" />
      </Button>
      {item.type === "scripture" ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className={buttonClassName}
          onClick={(e) => {
            e.stopPropagation()
            actions.editScripture(item as ScriptureScheduleItem)
          }}
          title={t("all.editVerses")}
        >
          <PencilIcon className="size-3" />
        </Button>
      ) : item.type === "lexicon" ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className={buttonClassName}
          disabled={!(item as LexiconScheduleItem).cardData}
          onClick={(e) => {
            e.stopPropagation()
            actions.editLexicon(item as LexiconScheduleItem)
          }}
          title={
            (item as LexiconScheduleItem).cardData
              ? t("all.formatLexicalSummary")
              : t("all.lexicalSummaryLegacy")
          }
        >
          <PencilIcon className="size-3" />
        </Button>
      ) : (
        item.type !== "header" && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={buttonClassName}
            onClick={(e) => {
              e.stopPropagation()
              actions.editProperties(item)
            }}
            title={t("actions.editProperties")}
          >
            <SettingsIcon className="size-3" />
          </Button>
        )
      )}
    </>
  )
}

export const ScheduleListRow = memo(function ScheduleListRow({
  item,
  index,
  scheduleId,
  deck,
  baseSlideIndex,
  isActive,
  isSelected,
  isHighlighted,
  isExpanded,
  activeSlideIndex,
  isDragOver,
  isDragging,
  dropBefore,
  dropAfter,
  actions,
}: ScheduleRowProps) {
  const hasMultipleSlides = !!deck && deck.slides.length > 1

  // Dynamic label truncation: when the slide-count badge is shown (active
  // multi-slide item), cut the label further so the badge and the trailing
  // action icons always have room.
  const showsBadge = isActive && hasMultipleSlides
  const labelMaxChars = showsBadge ? 18 : 25
  const displayLabel =
    item.label.length > labelMaxChars
      ? `${item.label.slice(0, labelMaxChars)}…`
      : item.label

  return (
    // content-visibility: the browser skips layout/paint for off-screen rows
    // (the long-schedule cost) while they stay in the DOM — drag hit-testing
    // and scroll-to-active query rows there, which a JS virtualizer would break.
    // `auto` in the intrinsic size remembers each row's real height once seen.
    <div className="min-w-0 overflow-hidden [contain-intrinsic-size:auto_36px] [content-visibility:auto]">
      <div
        data-schedule-idx={index}
        data-schedule-item-id={item.id}
        aria-current={isActive ? "step" : undefined}
        className={cn(
          "group flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors",
          item.type === "header" &&
            "mt-1 border-b border-border/50 pt-3 pb-2 font-semibold tracking-wider uppercase",
          isActive
            ? "bg-primary/25 text-foreground ring-2 ring-primary ring-inset"
            : isSelected
              ? "bg-primary/15 text-foreground ring-1 ring-primary/60 ring-inset"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          isDragOver && "border-t-2 border-t-primary",
          dropBefore && "border-t-2 border-t-primary",
          dropAfter && "border-b-2 border-b-primary",
          isDragging && "opacity-40",
          isHighlighted &&
            "animate-pulse border border-warning/40 bg-warning/15 text-foreground"
        )}
        onClick={() => selectRow(item, index)}
        onDoubleClick={() => presentRowLive(item, index)}
      >
        <span
          className="flex touch-none items-center"
          onPointerDown={(e) => actions.startDrag(e, index)}
        >
          <GripVerticalIcon className="size-3 shrink-0 cursor-grab text-muted-foreground/30 opacity-0 transition-opacity group-hover:opacity-100 active:cursor-grabbing" />
        </span>
        {hasMultipleSlides && (
          <button
            type="button"
            className="shrink-0 text-muted-foreground transition-transform"
            onClick={(e) => {
              e.stopPropagation()
              actions.toggleExpanded(item.id)
            }}
          >
            <ChevronRightIcon
              className={cn(
                "size-3 transition-transform",
                isExpanded && "rotate-90"
              )}
            />
          </button>
        )}
        <span className="shrink-0 text-muted-foreground">
          {TYPE_ICONS[item.type]}
        </span>
        <span className="min-w-0 shrink truncate" title={item.label}>
          {displayLabel}
        </span>

        {showsBadge && (
          <Badge
            variant="outline"
            className="shrink-0 px-1 text-[0.5rem] tabular-nums"
          >
            {(activeSlideIndex ?? baseSlideIndex) + 1} / {deck.slides.length}
          </Badge>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {item.type === "media" && (
            <MediaSyncBadge mediaAssetId={item.mediaAssetId} />
          )}
          <ItemPresence scheduleId={scheduleId} itemId={item.id} />
          <RowActionButtons
            item={item}
            index={index}
            scheduleId={scheduleId}
            actions={actions}
            buttonClassName="size-6"
            confirmDeckSize={hasMultipleSlides ? deck.slides.length : undefined}
          />
        </div>
      </div>
      {isExpanded && hasMultipleSlides && (
        <RowSlideStrip
          item={item}
          index={index}
          deck={deck}
          isActive={isActive}
          activeSlideIndex={activeSlideIndex}
          baseSlideIndex={baseSlideIndex}
        />
      )}
    </div>
  )
})

const GRID_BUTTON_CLASS =
  "size-6 rounded bg-sunken/40 text-foreground hover:bg-sunken/60"

export const ScheduleGridCell = memo(function ScheduleGridCell({
  item,
  index,
  scheduleId,
  deck,
  baseSlideIndex,
  isActive,
  isSelected,
  isHighlighted,
  isExpanded,
  activeSlideIndex,
  isDragOver,
  isDragging,
  dropBefore,
  dropAfter,
  actions,
}: ScheduleRowProps) {
  const { t } = useTranslation("schedule")
  const hasMultipleSlides = !!deck && deck.slides.length > 1
  return (
    <>
      <div
        data-schedule-idx={index}
        data-schedule-item-id={item.id}
        aria-current={isActive ? "step" : undefined}
        className={cn(
          // Off-screen cells skip layout/paint (see ScheduleListRow).
          "group flex cursor-pointer flex-col overflow-hidden rounded-lg border transition-colors [contain-intrinsic-size:auto_140px] [content-visibility:auto]",
          isActive
            ? "border-primary bg-primary/25 ring-2 ring-primary ring-inset"
            : isSelected
              ? "border-primary/60 bg-primary/15 ring-1 ring-primary/60 ring-inset"
              : "border-border hover:border-primary/50",
          isDragOver && "border-2 border-primary",
          dropBefore && "border-t-2 border-t-primary",
          dropAfter && "border-b-2 border-b-primary",
          isDragging && "opacity-40",
          isHighlighted && "animate-pulse border-warning/40 bg-warning/15"
        )}
        onClick={() => selectRow(item, index)}
        onDoubleClick={() => presentRowLive(item, index)}
      >
        <div className="relative">
          <span
            className="absolute top-1 left-1 z-10 flex touch-none items-center rounded bg-sunken/40 p-0.5 opacity-0 transition-opacity group-hover:opacity-100"
            onPointerDown={(e) => {
              e.stopPropagation()
              actions.startDrag(e, index)
            }}
          >
            <GripVerticalIcon className="size-3 cursor-grab text-foreground active:cursor-grabbing" />
          </span>
          <ScheduleItemThumbnail item={item} />
          {hasMultipleSlides && (
            <span
              className="absolute top-1 right-1 z-10 flex items-center gap-1 rounded-md bg-primary px-1.5 py-0.5 text-[0.65rem] font-semibold text-primary-foreground tabular-nums shadow-md ring-1 ring-sunken/10"
              title={`${deck.slides.length} slides`}
            >
              <LayersIcon className="size-3" />
              {deck.slides.length}
            </span>
          )}
          <div className="absolute right-1 bottom-1 z-10 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            <RowActionButtons
              item={item}
              index={index}
              scheduleId={scheduleId}
              actions={actions}
              buttonClassName={GRID_BUTTON_CLASS}
            />
          </div>
        </div>
        <div className="flex items-center gap-1 px-1.5 py-1">
          {hasMultipleSlides && (
            <button
              type="button"
              className="flex shrink-0 items-center gap-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
              onClick={(e) => {
                e.stopPropagation()
                actions.toggleExpanded(item.id)
              }}
              title={
                isExpanded ? t("all.collapseSlides") : t("all.expandSlides")
              }
            >
              {isExpanded ? t("all.collapse") : t("all.expand")}
              <ChevronRightIcon
                className={cn(
                  "size-3 transition-transform",
                  isExpanded && "rotate-90"
                )}
              />
            </button>
          )}
          <span className="shrink-0 text-muted-foreground">
            {TYPE_ICONS[item.type]}
          </span>
          <span className="min-w-0 truncate text-[0.625rem] text-foreground">
            {item.label}
          </span>
          {item.type === "media" && (
            <MediaSyncBadge
              mediaAssetId={item.mediaAssetId}
              className="ml-auto"
            />
          )}
          <ItemPresence
            scheduleId={scheduleId}
            itemId={item.id}
            className="ml-auto"
          />
        </div>
      </div>
      {isExpanded && hasMultipleSlides && (
        <div className="col-span-full">
          <RowSlideStrip
            item={item}
            index={index}
            deck={deck}
            isActive={isActive}
            activeSlideIndex={activeSlideIndex}
            baseSlideIndex={baseSlideIndex}
          />
        </div>
      )}
    </>
  )
})
