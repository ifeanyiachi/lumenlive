import { useState, useRef, useEffect, useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import {
  SkipBackIcon,
  SkipForwardIcon,
  ListIcon,
  LayoutGridIcon,
  ImageIcon as LucideImageIcon,
  LocateIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useScheduleStore } from "@/stores/schedule-store"
import { isScriptureCollection } from "@/lib/search/scripture-collection"
import { usePresentationStore } from "@/stores/presentation-store"
import { useThemesStore } from "@/stores/themes"
import { useSettingsStore, useSongStore } from "@/stores"
import { useOsFileDrop } from "@/hooks/use-os-file-drop"
import { isEditableTarget } from "@/lib/dom/is-editable-target"
import { addAssetsToSchedule } from "@/lib/schedule-media"
import {
  generateSlidesFromSong,
  resolveSongSlideOptions,
} from "@/lib/song/song-to-slides"
import { useDropZone, useDragStore, type DragKind } from "@/stores/drag-store"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import {
  getTypeLabels,
  getQuickActions,
  type QuickAction,
} from "@/components/schedule/schedule-utils"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import {
  ScheduleGridCell,
  ScheduleListRow,
  type ScheduleRowActions,
  type ScheduleRowProps,
} from "@/components/schedule/tabs/schedule-rows"
import { insertIndexAt, rowIndexAt, type RowBox } from "@/lib/schedule-hit-test"
import {
  NO_EXPANDED_ROWS,
  createItemMemo,
  followActiveItem,
  isRowExpanded,
  resolveRowDeck,
  toggleRowExpanded,
  type ExpandedRows,
  type RowDeck,
} from "@/lib/schedule-row-deck"
import { handleScheduleDrop } from "@/lib/schedule-drop"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { findOutput } from "@/lib/broadcast/output-selectors"
import { buildThemeRegistry } from "@/lib/theme/registry"
import { resolveScriptureTheme } from "@/lib/theme/resolve"
import { presentScripture } from "@/lib/theme/present"
import { toVerseRenderData } from "@/hooks/use-broadcast"
import { collectionVerseToVerse } from "@/lib/search/scripture-collection"
import type {
  ScheduleItem,
  ScriptureScheduleItem,
  SongScheduleItem,
  LexiconScheduleItem,
} from "@/types/schedule"
import type { Presentation, Slide } from "@/types/slide"
import type { VerseRenderData } from "@/types/broadcast"

/** Per-item preview-deck memos (see `createItemMemo`). */
const songDeckMemo = createItemMemo<Presentation | null>()
const scriptureDeckMemo = createItemMemo<RowDeck | null>()

export function ScheduleAllTab({
  onEditProperties,
  onEditScripture,
  onEditLexicon,
  onStageNewItem,
}: {
  onEditProperties: (item: ScheduleItem) => void
  onEditScripture: (item: ScriptureScheduleItem) => void
  onEditLexicon: (item: LexiconScheduleItem) => void
  onStageNewItem: (item: ScheduleItem) => void
}) {
  const { t } = useTranslation("schedule")
  const typeLabels = getTypeLabels()
  const quickActions = getQuickActions()
  const schedules = useScheduleStore((s) => s.schedules)
  const activeScheduleId = useScheduleStore((s) => s.activeScheduleId)
  const activeItemIndex = useScheduleStore((s) => s.activeItemIndex)
  const activeSlideIndex = useScheduleStore((s) => s.activeSlideIndex)
  const selectedItemId = useScheduleStore((s) => s.selectedItemId)
  const highlightedId = useScheduleStore((s) => s.highlightedId)
  const presentations = usePresentationStore((s) => s.presentations)
  const customThemes = useThemesStore((s) => s.customThemes)
  const songs = useSongStore((s) => s.songs)
  const songSlideDefaults = useSettingsStore((s) => s.songSlideDefaults)
  // Persisted in settings so the operator's choice survives tab switches (Radix
  // unmounts the inactive tab) and restarts — it changes only on toggle.
  const viewMode = useSettingsStore((s) => s.scheduleViewMode)
  const setViewMode = useSettingsStore((s) => s.setScheduleViewMode)
  // The main output's scripture theme drives the collection preview deck; narrow
  // to just the theme id so unrelated output changes don't rebuild every deck.
  const mainThemeId = useBroadcastStore(
    (s) => findOutput(s.outputs, "main")?.themeId ?? ""
  )
  const [editingName, setEditingName] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [expanded, setExpanded] = useState<ExpandedRows>(NO_EXPANDED_ROWS)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const dragIndexRef = useRef<number | null>(null)
  // Insertion point (0..items.length) for an external quick-add drag hovering
  // the list. Drives the same indicator line as internal reordering and the
  // position the payload lands at. The ref mirrors it so the drop handler can
  // read the latest value without re-registering the zone.
  const [externalDropIndex, setExternalDropIndex] = useState<number | null>(
    null
  )
  const externalDropIndexRef = useRef<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const dropZoneRef = useRef<HTMLDivElement>(null)
  const { isOver: fileDragOver, dropHandlers: mediaDropHandlers } =
    useOsFileDrop(dropZoneRef, {
      accept: ["image", "video", "audio"],
      onDrop: (assets) => addAssetsToSchedule(assets),
    })

  const store = useScheduleStore.getState()
  const activeSchedule = schedules.find((sc) => sc.id === activeScheduleId)

  // Index presentations by id once per change, so each slide row is an O(1)
  // lookup instead of an O(presentations) find inside the items map.
  const presById = useMemo(() => {
    const m = new Map<string, (typeof presentations)[number]>()
    for (const p of presentations) m.set(p.id, p)
    return m
  }, [presentations])

  // A song item expands into a multi-slide deck at go-live exactly like a
  // grouped slide deck. Generate that deck here too (keyed by schedule-item id)
  // so the row can show the same expand chevron, slide-count badge, and slide
  // strip — otherwise the operator sees one row and can't tell it holds more
  // than the first slide. The generator is deterministic, so this preview deck
  // matches the go-live deck slide-for-slide (only the random ids differ).
  const songDeckByItemId = useMemo(() => {
    const m = new Map<string, Presentation>()
    const items = activeSchedule?.items ?? []
    const songById = new Map(songs.map((s) => [s.id, s]))
    for (const item of items) {
      if (item.type !== "song") continue
      const si = item as SongScheduleItem
      const song = songById.get(si.songId)
      if (!song) continue
      // Regenerate only when this item, its song, or the defaults/themes
      // changed — not on every edit elsewhere in the schedule.
      const deck = songDeckMemo(
        si,
        [song, songSlideDefaults, customThemes],
        () => {
          const arrangement =
            (si.arrangementId
              ? song.arrangements.find((a) => a.id === si.arrangementId)
              : undefined) ??
            song.arrangements.find((a) => a.isDefault) ??
            song.arrangements[0]
          if (!arrangement) return null
          const base = resolveSongSlideOptions(
            songSlideDefaults,
            song.slideOptions
          )
          const options = si.themeId ? { ...base, themeId: si.themeId } : base
          return generateSlidesFromSong(
            song,
            arrangement,
            options,
            undefined,
            undefined,
            customThemes
          )
        }
      )
      if (deck) m.set(item.id, deck)
    }
    return m
  }, [activeSchedule?.items, songs, songSlideDefaults, customThemes])

  // A scripture *collection* expands into a deck exactly like a song: one slide
  // per verse, in canonical order. Build the preview deck
  // here so the row shows the same chevron / count badge / slide strip. Scripture
  // slides are style-only (decision D2), so each slide rides its verse render data
  // in `verses[i]` for the strip to draw. The takes mirror the go-live present
  // path in the navigation slice, so the preview matches slide-for-slide.
  const scriptureDeckByItemId = useMemo(() => {
    const m = new Map<string, RowDeck>()
    const items = activeSchedule?.items ?? []
    // Built only if some collection deck actually needs (re)building.
    let themes: ReturnType<typeof buildThemeRegistry> | undefined
    const buildDeck = (item: ScheduleItem): RowDeck | null => {
      const si = item as ScriptureScheduleItem
      if (!si.groupCollection || !si.collectionVerses?.length) return null
      themes ??= buildThemeRegistry(customThemes)
      const theme =
        resolveScriptureTheme(si.themeId ?? mainThemeId, themes) ??
        themes.find((t) => t.type === "scripture")
      if (!theme) return null
      const abbr = si.cachedReference.match(/\(([^)]+)\)/)?.[1] ?? "KJV"
      // One slide per verse, in canonical order — each applying that verse's own
      // item-scoped styled edit (cv.segment), never a global store.
      const takes: VerseRenderData[] = si.collectionVerses.map((cv) =>
        toVerseRenderData(
          collectionVerseToVerse(cv),
          abbr,
          undefined,
          cv.segment ? [cv.segment] : undefined
        )
      )
      const slides: Slide[] = []
      const payloads: (VerseRenderData | undefined)[] = []
      takes.forEach((take, i) => {
        const presented = presentScripture(
          theme,
          { type: "scripture", verse: take },
          () => `scr-${item.id}-${i}`
        )[0]
        slides.push(presented.slide)
        payloads.push(presented.scriptureContent)
      })
      return { slides, verses: payloads }
    }
    for (const item of items) {
      if (item.type !== "scripture") continue
      const deck = scriptureDeckMemo(item, [customThemes, mainThemeId], () =>
        buildDeck(item)
      )
      if (deck) m.set(item.id, deck)
    }
    return m
  }, [activeSchedule?.items, customThemes, mainThemeId])

  // Auto-expand the active item when it becomes active, if it's a slide, and
  // collapse the previous auto-expansion (manual expansions stay open).
  // Adjusted during render (rather than in an effect) to avoid cascading renders.
  const [prevActiveItemIndex, setPrevActiveItemIndex] =
    useState(activeItemIndex)
  if (prevActiveItemIndex !== activeItemIndex) {
    setPrevActiveItemIndex(activeItemIndex)
    const activeItem =
      activeItemIndex !== null
        ? activeSchedule?.items[activeItemIndex]
        : undefined
    setExpanded((prev) => followActiveItem(prev, activeItem))
  }

  // Drag hit-testing works on a snapshot of the row boxes taken when a drag
  // starts (or enters the list), not on a full-list layout read per pointer
  // move. Boxes are relative to the list's top, so a scroll mid-drag is
  // absorbed by re-reading just the list's own position (see `listY`).
  const rowBoxesRef = useRef<RowBox[] | null>(null)
  const externalBoxesRef = useRef<RowBox[] | null>(null)
  const measureRows = useCallback((): RowBox[] => {
    const list = listRef.current
    if (!list) return []
    const base = list.getBoundingClientRect().top
    return Array.from(
      list.querySelectorAll<HTMLElement>("[data-schedule-idx]"),
      (el) => {
        const r = el.getBoundingClientRect()
        return {
          index: Number(el.dataset.scheduleIdx),
          top: r.top - base,
          bottom: r.bottom - base,
        }
      }
    )
  }, [])
  const listY = useCallback(
    (clientY: number) =>
      clientY - (listRef.current?.getBoundingClientRect().top ?? 0),
    []
  )

  // Row handlers, identity-stable so the memoized rows hold. The edit
  // callbacks come from the parent as fresh closures each render, so they are
  // read through a ref (updated after commit) instead of being dependencies.
  const editCallbacksRef = useRef({
    onEditProperties,
    onEditScripture,
    onEditLexicon,
  })
  useEffect(() => {
    editCallbacksRef.current = {
      onEditProperties,
      onEditScripture,
      onEditLexicon,
    }
  })
  const rowActions = useMemo<ScheduleRowActions>(
    () => ({
      startDrag: (e, index) => {
        const target = e.currentTarget as HTMLElement
        target.setPointerCapture(e.pointerId)
        dragIndexRef.current = index
        rowBoxesRef.current = measureRows()
        setDraggingIndex(index)
      },
      toggleExpanded: (itemId) =>
        setExpanded((prev) => toggleRowExpanded(prev, itemId)),
      editProperties: (item) => editCallbacksRef.current.onEditProperties(item),
      editScripture: (item) => editCallbacksRef.current.onEditScripture(item),
      editLexicon: (item) => editCallbacksRef.current.onEditLexicon(item),
    }),
    [measureRows]
  )

  const scrollToActiveItem = useCallback(() => {
    if (activeItemIndex === null || !activeSchedule) return
    const item = activeSchedule.items[activeItemIndex]
    if (!item) return
    document
      .querySelector(`[data-schedule-item-id="${item.id}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }, [activeItemIndex, activeSchedule])

  // Auto-scroll to active item when it changes (prev/next navigation).
  useEffect(() => {
    scrollToActiveItem()
  }, [scrollToActiveItem])

  // Bring a flash-highlighted duplicate into view so the flash is never missed.
  useEffect(() => {
    if (!highlightedId) return
    document
      .querySelector(`[data-schedule-item-id="${highlightedId}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }, [highlightedId])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!activeSchedule) return
      // Don't hijack arrow keys while the operator is typing in a field.
      if (isEditableTarget(e.target)) return
      // Up/Down move the selection through the schedule list (staging each item
      // into the Program preview), replacing the prev/next buttons. preventDefault
      // stops the arrow keys from scrolling the list instead. Skip when the book
      // search panel is focused — it owns the arrows for verse navigation.
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (document.activeElement?.closest('[data-slot="search-panel"]'))
          return
        e.preventDefault()
        // Step whole items (skipping headers), staging each into the Program
        // preview. Shared with the global N/P shortcuts via the store action.
        useScheduleStore
          .getState()
          .goToAdjacentItem(e.key === "ArrowDown" ? 1 : -1)
        return
      }
      // Left/Right step within a deck-bearing item — grouped slides, songs, and
      // scripture collections (multi-verse "group verses") — matching the
      // prev/next transport buttons. Leaving other item types alone avoids
      // clashing with the media panel's own Left/Right.
      if (activeItemIndex === null) return
      const item = activeSchedule.items[activeItemIndex]
      const isDeckItem =
        item?.type === "slide" ||
        item?.type === "song" ||
        (item?.type === "scripture" && isScriptureCollection(item))
      if (!isDeckItem) return
      // Read the store lazily in the handler so this effect doesn't depend on
      // (and re-bind the listener for) the store reference.
      if (e.key === "ArrowRight") {
        e.preventDefault()
        useScheduleStore.getState().nextItem()
      } else if (e.key === "ArrowLeft") {
        e.preventDefault()
        useScheduleStore.getState().prevItem()
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [activeItemIndex, activeSchedule])

  const handleAddAction = (action: QuickAction) => {
    if (!activeScheduleId) return
    const item: ScheduleItem = action.build(activeSchedule?.items.length ?? 0)
    // Placeholders are unconfigured, so identical ones are not duplicates —
    // the properties modal is where they become real content.
    if (item.type === "header") {
      store.addItem(activeScheduleId, item, { dedupe: false })
      toast.success(t("toast.itemAdded", { type: typeLabels[item.type] }))
      return
    }
    store.addItem(activeScheduleId, item, { dedupe: false })
    onStageNewItem(item)
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    const boxes = rowBoxesRef.current
    if (dragIndexRef.current === null || !boxes) return
    const idx = rowIndexAt(boxes, listY(e.clientY))
    if (idx === null) return
    setDragOverIndex(idx !== dragIndexRef.current ? idx : null)
  }

  const handlePointerUp = () => {
    const from = dragIndexRef.current
    if (
      from !== null &&
      dragOverIndex !== null &&
      from !== dragOverIndex &&
      activeScheduleId
    ) {
      store.reorderItem(activeScheduleId, from, dragOverIndex)
    }
    dragIndexRef.current = null
    rowBoxesRef.current = null
    setDraggingIndex(null)
    setDragOverIndex(null)
  }

  // While a quick-add drag hovers the list, track the insertion index so the
  // indicator line follows the cursor. Subscribing imperatively (not via a
  // reactive selector) keeps the ~per-pixel move updates off the render path;
  // we only re-render when the computed index actually changes.
  const ACCEPTED_KINDS: DragKind[] = useMemo(
    () => ["verses", "media", "slide", "song"],
    []
  )
  useEffect(() => {
    return useDragStore.subscribe((state) => {
      const rect = dropZoneRef.current?.getBoundingClientRect()
      const inZone =
        state.active &&
        state.payload !== null &&
        ACCEPTED_KINDS.includes(state.payload.kind) &&
        rect !== undefined &&
        state.x >= rect.left &&
        state.x <= rect.right &&
        state.y >= rect.top &&
        state.y <= rect.bottom
      if (!inZone) {
        externalDropIndexRef.current = null
        externalBoxesRef.current = null
        setExternalDropIndex((prev) => (prev === null ? prev : null))
        return
      }
      // Measure once when the drag enters the list, then binary-search.
      externalBoxesRef.current ??= measureRows()
      const idx = insertIndexAt(externalBoxesRef.current, listY(state.y))
      externalDropIndexRef.current = idx
      setExternalDropIndex((prev) => (prev === idx ? prev : idx))
    })
  }, [ACCEPTED_KINDS, measureRows, listY])

  const dragOver = useDropZone(dropZoneRef, {
    accepts: ACCEPTED_KINDS,
    onDrop: (p) => {
      handleScheduleDrop(p, externalDropIndexRef.current ?? undefined)
      externalDropIndexRef.current = null
      setExternalDropIndex(null)
    },
  })

  // Total row count, used to render the trailing indicator when a quick-add
  // drag targets the end of the list (insertion index === itemCount).
  const itemCount = activeSchedule?.items.length ?? 0

  // Per-row props: primitives plus identity-stable objects, so only rows whose
  // state actually changed re-render (see `schedule-rows.tsx`).
  const rowProps = (item: ScheduleItem, index: number): ScheduleRowProps => {
    const { deck, baseSlideIndex } = resolveRowDeck(
      item,
      presById,
      songDeckByItemId,
      scriptureDeckByItemId
    )
    const isActive = activeItemIndex === index
    return {
      item,
      index,
      scheduleId: activeScheduleId,
      deck,
      baseSlideIndex,
      isActive,
      isSelected: selectedItemId === item.id,
      isHighlighted: item.id === highlightedId,
      isExpanded: isRowExpanded(expanded, item.id),
      activeSlideIndex: isActive ? activeSlideIndex : null,
      isDragOver: dragOverIndex === index,
      isDragging: draggingIndex === index,
      dropBefore: externalDropIndex === index,
      dropAfter: externalDropIndex === itemCount && index === itemCount - 1,
      actions: rowActions,
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Schedule selector */}
      <div className="border-b border-border p-2">
        <div className="flex items-center gap-1">
          <select
            className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground"
            value={activeScheduleId ?? ""}
            onChange={(e) => store.setActiveSchedule(e.target.value || null)}
          >
            <option value="">{t("all.selectSchedule")}</option>
            {schedules.map((sc) => (
              <option key={sc.id} value={sc.id}>
                {sc.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Schedule name editor + view toggle */}
      {activeSchedule && (
        <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
          {editingName ? (
            <Input
              autoFocus
              className="h-7 min-w-0 flex-1 text-xs"
              value={activeSchedule.name}
              onChange={(e) =>
                store.renameSchedule(activeScheduleId!, e.target.value)
              }
              onBlur={() => setEditingName(false)}
              onKeyDown={(e) => e.key === "Enter" && setEditingName(false)}
            />
          ) : (
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left text-xs font-medium text-foreground hover:text-primary"
              onClick={() => setEditingName(true)}
            >
              {activeSchedule.name}
            </button>
          )}
          {activeSchedule.items.length > 0 && (
            <button
              onClick={() => setConfirmClear(true)}
              className="shrink-0 text-[0.625rem] text-muted-foreground transition-colors hover:text-foreground"
            >
              Clear all
            </button>
          )}
          <div className="flex shrink-0 items-center rounded-md border border-border">
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(
                "size-6 rounded-r-none",
                viewMode === "list" && "bg-accent"
              )}
              onClick={() => setViewMode("list")}
              title={t("all.listView")}
            >
              <ListIcon className="size-3" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className={cn(
                "size-6 rounded-l-none",
                viewMode === "thumbnail" && "bg-accent"
              )}
              onClick={() => setViewMode("thumbnail")}
              title={t("all.thumbnailView")}
            >
              <LayoutGridIcon className="size-3" />
            </Button>
          </div>
        </div>
      )}

      {/* Item list / thumbnail grid */}
      <div
        ref={dropZoneRef}
        className={cn(
          "relative min-h-0 flex-1",
          dragOver && "bg-primary/5 ring-2 ring-primary/50 ring-inset",
          fileDragOver && "bg-success/5 ring-2 ring-success/50 ring-inset"
        )}
        {...mediaDropHandlers}
      >
        {fileDragOver && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-success/5">
            <div className="flex flex-col items-center gap-1 text-success-text dark:text-success-text">
              <LucideImageIcon className="size-6" />
              <span className="text-xs font-medium">Drop media here</span>
            </div>
          </div>
        )}
        <ScrollArea className="size-full">
          {viewMode === "list" ? (
            <div
              ref={listRef}
              // pr-3 reserves a gutter so row action icons clear the ScrollArea's
              // overlay scrollbar (which otherwise sits on top of the gear button).
              className="flex flex-col gap-0.5 p-1.5 pr-3"
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
            >
              {activeSchedule?.items.map((item, index) => (
                <ScheduleListRow key={item.id} {...rowProps(item, index)} />
              ))}
            </div>
          ) : (
            <div
              ref={listRef}
              className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2 p-2"
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
            >
              {activeSchedule?.items.map((item, index) => (
                <ScheduleGridCell key={item.id} {...rowProps(item, index)} />
              ))}
            </div>
          )}

          {activeSchedule && activeSchedule.items.length === 0 && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("all.addItemsHint")}
            </p>
          )}

          {!activeSchedule && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t("all.selectSchedule")}
            </p>
          )}
        </ScrollArea>
      </div>

      {/* Add item toolbar + transport */}
      {activeSchedule && (
        <div className="border-t border-border">
          <div className="flex items-center gap-1 p-2">
            {quickActions.map((action) => (
              <Button
                key={action.id}
                variant="ghost"
                size="sm"
                className="h-7 flex-1 gap-1 text-[0.625rem]"
                onClick={() => handleAddAction(action)}
              >
                {action.icon}
                {action.label}
              </Button>
            ))}
          </div>
          <div className="flex items-center justify-center gap-2 border-t border-border px-2 py-1.5">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => store.prevItem()}
              title={t("all.previousItem")}
            >
              <SkipBackIcon className="size-3.5" />
            </Button>
            <span className="text-[0.625rem] text-muted-foreground">
              {activeItemIndex !== null ? activeItemIndex + 1 : "—"} /{" "}
              {activeSchedule.items.length}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => store.nextItem()}
              title={t("all.nextItem")}
            >
              <SkipForwardIcon className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={scrollToActiveItem}
              disabled={activeItemIndex === null}
              title={t("all.goToCurrentItem")}
            >
              <LocateIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={t("all.clearAllItems")}
        description={t("all.clearDescription", {
          count: activeSchedule?.items.length ?? 0,
          name: activeSchedule?.name ?? "",
        })}
        confirmLabel={t("actions.clearAll")}
        onConfirm={() => {
          if (!activeScheduleId) return
          store.clearItems(activeScheduleId)
          toast(t("toast.scheduleCleared"))
        }}
      />
    </div>
  )
}
