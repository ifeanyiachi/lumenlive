import { useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  CopyIcon,
  PlusIcon,
  PresentationIcon,
  TrashIcon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { PanelHeader } from "@/components/ui/panel-header"
import { ScrollArea } from "@/components/ui/scroll-area"
import { PresentationCard } from "@/components/slides/presentation-card"
import { usePresentationStore } from "@/stores/presentation-store"
import {
  parsePptxFile,
  commitImportedPresentation,
} from "@/lib/pptx-import-runner"
import {
  applyFontSubstitutions,
  findUnmatchedFontVariants,
  BUNDLED_FONTS,
  type FontSubstitution,
  type UnmatchedFontVariant,
} from "@/lib/pptx-fonts"
import { useLocalFonts } from "@/hooks/use-local-fonts"
import { PptxFontReconcileDialog } from "@/components/slides/pptx-font-reconcile-dialog"
import { ImportRenameDialog } from "@/components/slides/import-rename-dialog"
import { requireFeature } from "@/components/entitlements/require-feature"
import {
  isPresentationNameTaken,
  makeUniquePresentationName,
} from "@/lib/presentation/naming"
import { sortByCreatedDesc } from "@/lib/created-order"
import type { Presentation } from "@/types/slide"

export function PresentationGrid() {
  const { t } = useTranslation("slides")
  const allPresentations = usePresentationStore((s) => s.presentations)
  const searchQuery = usePresentationStore((s) => s.searchQuery)
  const selectedId = usePresentationStore((s) => s.selectedPresentationId)
  const checkedIds = usePresentationStore((s) => s.checkedPresentationIds)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Shift-click range anchor: the last deck plainly clicked or checked.
  const selectionAnchorId = useRef<string | null>(selectedId)
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const { fonts: localFonts } = useLocalFonts()
  // A parsed-but-not-yet-committed deck awaiting font reconciliation.
  const [pending, setPending] = useState<{
    presentation: Presentation
    unmatched: UnmatchedFontVariant[]
  } | null>(null)
  // A parsed deck whose name collides with an existing one, awaiting a rename.
  const [renaming, setRenaming] = useState<{
    presentation: Presentation
    fileName: string
    suggestion: string
  } | null>(null)
  // The deck awaiting delete confirmation. Captured when the dialog opens so
  // the confirm acts on that deck even if the selection changes meanwhile.
  const [pendingDelete, setPendingDelete] = useState<{
    id: string
    name: string
  } | null>(null)

  const presentations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const filtered = q
      ? allPresentations.filter((p) => p.name.toLowerCase().includes(q))
      : allPresentations
    // Newest first, so a fresh import or duplicate lands at the top.
    return sortByCreatedDesc(filtered)
  }, [allPresentations, searchQuery])

  // O(1) membership for the card loop.
  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds])
  const checkedCount = checkedIds.length

  const handleSelectPresentation = (
    id: string,
    shiftKey: boolean,
    checkbox: boolean
  ) => {
    const store = usePresentationStore.getState()
    if (shiftKey) {
      store.checkPresentationRange(
        presentations.map((p) => p.id),
        selectionAnchorId.current,
        id
      )
      return
    }
    selectionAnchorId.current = id
    if (checkbox) store.toggleCheckedPresentation(id)
    else store.setSelectedPresentation(id)
  }

  const selectedPresentation = useMemo(
    () => allPresentations.find((p) => p.id === selectedId) ?? null,
    [allPresentations, selectedId]
  )

  const handleCreate = () => {
    // Open the editor on a fresh draft; it's only added to the library on save.
    usePresentationStore.getState().startEditingNewPresentation()
  }

  const handleEdit = (id: string) => {
    usePresentationStore.getState().startEditing(id)
  }

  // Actually add the deck to the library and select it. Name uniqueness is
  // guaranteed by the caller (commitAndSelect), so this never overwrites.
  const doCommit = (presentation: Presentation, fileName: string) => {
    const id = commitImportedPresentation(presentation)
    usePresentationStore.getState().setSelectedPresentation(id)
    toast.success(t("grid.imported", { fileName }))
  }

  // Deck names must be unique. If the imported name collides with one already in
  // the library, prompt for a new name (pre-filled with a unique suggestion)
  // before committing instead of silently creating a duplicate.
  const commitAndSelect = (presentation: Presentation, fileName: string) => {
    const decks = usePresentationStore.getState().presentations
    if (isPresentationNameTaken(decks, presentation.name)) {
      setRenaming({
        presentation,
        fileName,
        suggestion: makeUniquePresentationName(decks, presentation.name),
      })
      return
    }
    doCommit(presentation, fileName)
  }

  const handleRenameConfirm = (name: string) => {
    if (!renaming) return
    doCommit({ ...renaming.presentation, name }, renaming.fileName)
    setRenaming(null)
  }

  const handleImportPptx = async (file: File) => {
    setImporting(true)
    try {
      const presentation = await parsePptxFile(file)
      // Fonts the app can actually render: enumerated local fonts plus the
      // web fonts bundled with the app. Anything else falls back at render time
      // and looks distorted, so surface it for replacement first.
      const available = [...localFonts, ...BUNDLED_FONTS]
      const unmatched = findUnmatchedFontVariants(presentation, available)
      if (unmatched.length === 0) {
        commitAndSelect(presentation, file.name)
        return
      }
      setPending({ presentation, unmatched })
    } catch (err) {
      toast.error(
        t("grid.importFailed", {
          message: err instanceof Error ? err.message : t("grid.unknownError"),
        })
      )
    } finally {
      setImporting(false)
    }
  }

  const handleReconcileConfirm = (subs: Map<string, FontSubstitution>) => {
    if (!pending) return
    commitAndSelect(
      applyFontSubstitutions(pending.presentation, subs),
      pending.presentation.name
    )
    setPending(null)
  }

  return (
    <div
      data-slot="presentation-grid"
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card"
    >
      <PanelHeader
        title={t("grid.title")}
        icon={<PresentationIcon className="size-3.5" />}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pptx"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ""
            if (file) void handleImportPptx(file)
          }}
        />
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          disabled={importing}
          onClick={() => {
            if (
              requireFeature("pptx_import", t("grid.powerPointImport"), () =>
                fileInputRef.current?.click()
              )
            )
              fileInputRef.current?.click()
          }}
          title={t("grid.importPowerPointTitle")}
        >
          <UploadIcon className="size-3" />
          {importing ? t("grid.importing") : t("grid.import")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          onClick={handleCreate}
        >
          <PlusIcon className="size-3" />
          {t("grid.new")}
        </Button>
      </PanelHeader>

      {/* Selection toolbar — mirrors the media grid: checked decks get bulk
          actions; otherwise a selected deck's actions replace the search row;
          clearing the selection restores it. */}
      {checkedCount > 0 ? (
        <div className="flex items-center gap-2 border-b border-border bg-primary/5 px-3 py-2">
          <span className="text-xs font-medium text-foreground">
            {t("grid.selected", { count: checkedCount })}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() =>
              usePresentationStore
                .getState()
                .checkAllPresentations(presentations.map((p) => p.id))
            }
          >
            {t("grid.selectAll")}
          </Button>
          <div className="flex-1" />
          <Button
            variant="destructive"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => setConfirmBulkDeleteOpen(true)}
          >
            <TrashIcon className="size-3" />
            {t("common.delete")}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("grid.clearSelection")}
            onClick={() => {
              usePresentationStore.getState().clearCheckedPresentations()
              selectionAnchorId.current = null
            }}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ) : selectedPresentation ? (
        <div className="flex items-center gap-2 border-b border-border bg-primary/5 px-3 py-2">
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {selectedPresentation.name}
          </span>
          <div className="flex-1" />
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() =>
              usePresentationStore
                .getState()
                .duplicatePresentation(selectedPresentation.id)
            }
          >
            <CopyIcon className="size-3" />
            {t("common.duplicate")}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() =>
              setPendingDelete({
                id: selectedPresentation.id,
                name: selectedPresentation.name,
              })
            }
          >
            <TrashIcon className="size-3" />
            {t("common.delete")}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("grid.clearSelection")}
            onClick={() =>
              usePresentationStore.getState().setSelectedPresentation(null)
            }
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 border-b border-border px-3 py-2">
          <Input
            placeholder={t("grid.searchPlaceholder")}
            value={searchQuery}
            onChange={(e) =>
              usePresentationStore.getState().setSearchQuery(e.target.value)
            }
            className="h-7 flex-1 text-xs"
          />
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        {presentations.length === 0 ? (
          <EmptyState
            size="lg"
            live={!!searchQuery}
            icon={<PresentationIcon />}
            title={searchQuery ? t("grid.noMatches") : t("grid.empty")}
            description={!searchQuery ? t("grid.emptyDescription") : undefined}
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3 p-3">
            {presentations.map((p) => (
              <PresentationCard
                key={p.id}
                presentation={p}
                selected={selectedId === p.id}
                checked={checkedSet.has(p.id)}
                onSelect={(shiftKey) =>
                  handleSelectPresentation(p.id, shiftKey, false)
                }
                onToggleCheck={(shiftKey) =>
                  handleSelectPresentation(p.id, shiftKey, true)
                }
                onEdit={() => handleEdit(p.id)}
              />
            ))}
          </div>
        )}
      </ScrollArea>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title={t("grid.deleteTitle")}
        description={t("grid.deleteDescription", {
          name: pendingDelete?.name ?? "",
        })}
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (pendingDelete) {
            usePresentationStore.getState().deletePresentation(pendingDelete.id)
          }
        }}
      />

      <ConfirmDialog
        open={confirmBulkDeleteOpen}
        onOpenChange={setConfirmBulkDeleteOpen}
        title={t("grid.deleteManyTitle", { count: checkedCount })}
        description={t("grid.deleteManyDescription", { count: checkedCount })}
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          // Read at confirm time: the checked set is what the dialog counted.
          const store = usePresentationStore.getState()
          store.deletePresentations(store.checkedPresentationIds)
          selectionAnchorId.current = null
        }}
      />

      <PptxFontReconcileDialog
        open={pending !== null}
        unmatched={pending?.unmatched ?? []}
        availableFonts={localFonts}
        onConfirm={handleReconcileConfirm}
        onCancel={() => setPending(null)}
      />

      <ImportRenameDialog
        open={renaming !== null}
        initialName={renaming?.suggestion ?? ""}
        isNameTaken={(name) =>
          isPresentationNameTaken(
            usePresentationStore.getState().presentations,
            name
          )
        }
        onConfirm={handleRenameConfirm}
        onCancel={() => setRenaming(null)}
      />
    </div>
  )
}
