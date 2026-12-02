import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  FileAudioIcon,
  FileImageIcon,
  FileVideoIcon,
  FolderOpenIcon,
  PlayIcon,
  PlusIcon,
  UploadIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import * as collab from "@/lib/collab"
import { formatBytes } from "@/lib/i18n/format"
import {
  addSharedFile,
  sendFileToHost,
  wantThumb,
} from "@/stores/collab/client-files"
import { useCollabFilesStore } from "@/stores/collab-files-store"
import { useCollabSessionStore } from "@/stores/collab-session-store"
import type { CatalogFile, SharedMediaType } from "@/types/collab-session"

const TYPE_ICON: Record<SharedMediaType, typeof FileImageIcon> = {
  image: FileImageIcon,
  video: FileVideoIcon,
  audio: FileAudioIcon,
}

/**
 * Collaborator: browse the host's shared folder, add a file from it to the
 * shared schedule (the host plays its own copy), or send a file to it. Only
 * shown while joined; renders nothing otherwise.
 */
export function HostFilesButton() {
  const { t } = useTranslation("settings")
  const joined = useCollabSessionStore((s) => s.client?.status === "joined")
  const [open, setOpen] = useState(false)
  if (!joined) return null
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => setOpen(true)}
        title={t("collaboration.files.button")}
        aria-label={t("collaboration.files.button")}
      >
        <FolderOpenIcon className="size-3.5" />
      </Button>
      <HostFilesDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

export function HostFilesDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation("settings")
  const catalog = useCollabFilesStore((s) => s.catalog)
  const sessionScheduleId = useCollabSessionStore(
    (s) => s.client?.sessionScheduleId ?? null
  )
  const [query, setQuery] = useState("")
  const [added, setAdded] = useState<Set<string>>(new Set())

  const files = useMemo(() => {
    const q = query.trim().toLowerCase()
    const all = catalog?.files ?? []
    return q ? all.filter((f) => f.rel.toLowerCase().includes(q)) : all
  }, [catalog, query])

  const onAdd = useCallback(
    (file: CatalogFile) => {
      if (!sessionScheduleId) return
      addSharedFile(file, sessionScheduleId)
      setAdded((s) => new Set(s).add(file.rel))
    },
    [sessionScheduleId]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-sm">
            {t("collaboration.files.title", {
              name: catalog?.folderName || t("collaboration.files.folder"),
            })}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t("collaboration.files.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input
            className="h-7 text-xs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("collaboration.files.search")}
          />
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 gap-1.5 text-xs"
            onClick={() => void sendFileToHost()}
          >
            <UploadIcon className="size-3" />
            {t("collaboration.files.send")}
          </Button>
        </div>
        <ScrollArea className="h-96 rounded-md border">
          {files.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">
              {catalog
                ? t("collaboration.files.empty")
                : t("collaboration.files.loading")}
            </p>
          ) : (
            <ul className="grid grid-cols-2 gap-2 p-2 sm:grid-cols-3">
              {files.map((file) => (
                <SharedFileCard
                  key={file.rel}
                  file={file}
                  added={added.has(file.rel)}
                  canAdd={sessionScheduleId !== null}
                  onAdd={onAdd}
                />
              ))}
            </ul>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}

/**
 * One shared file, media-library style: the host's preview (asked for once
 * the card scrolls into view), its name and size, and Add. Selects only its
 * own preview so other cards' arrivals don't re-render it.
 */
const SharedFileCard = memo(function SharedFileCard({
  file,
  added,
  canAdd,
  onAdd,
}: {
  file: CatalogFile
  added: boolean
  canAdd: boolean
  onAdd: (file: CatalogFile) => void
}) {
  const { t } = useTranslation("settings")
  const ref = useRef<HTMLLIElement>(null)
  const thumb = useCollabFilesStore(
    (s) => s.thumbs[collab.thumbKey(file.rel, file.modifiedMs)]
  )

  useEffect(() => {
    if (thumb !== undefined || file.mediaType === "audio") return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        wantThumb(file)
        observer.disconnect()
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [file, thumb])

  const Icon = TYPE_ICON[file.mediaType]
  return (
    <li
      ref={ref}
      className="flex flex-col overflow-hidden rounded-lg border bg-card"
    >
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-muted">
        {thumb ? (
          <img
            src={thumb}
            alt={file.name}
            className="size-full object-cover"
            draggable={false}
          />
        ) : (
          <Icon
            className={cn(
              "size-6 text-muted-foreground",
              thumb === undefined &&
                file.mediaType !== "audio" &&
                "animate-pulse"
            )}
          />
        )}
        {file.mediaType === "video" && thumb && (
          <span className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-sunken/60 text-foreground shadow-sm">
            <PlayIcon className="ml-px size-2.5 fill-current" />
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 p-1.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[0.6875rem]" title={file.rel}>
            {file.name}
          </span>
          <span className="text-[0.625rem] text-muted-foreground tabular-nums">
            {formatBytes(file.size)}
          </span>
        </span>
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          disabled={!canAdd || added}
          onClick={() => onAdd(file)}
          title={t("collaboration.files.add")}
        >
          <PlusIcon className="size-3" />
          {added
            ? t("collaboration.files.added")
            : t("collaboration.files.add")}
        </Button>
      </div>
    </li>
  )
})
