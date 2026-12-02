import { useEffect, useState } from "react"
import { FolderIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { pickSharedFolder } from "@/services/collab-gateway"
import {
  resolveMediaLibraryPath,
  revealMediaLibraryFolder,
} from "@/services/media-library-gateway"
import { useCollabFilesStore } from "@/stores/collab-files-store"
import { useCollabStore } from "@/stores/collab-store"

/**
 * Host: the one folder collaborators can browse, add to the schedule from,
 * and send files to (with approval). Defaults to the media library folder.
 */
export function SharedFolderRow() {
  const { t } = useTranslation("settings")
  const chosen = useCollabStore((s) => s.sharedFolder)
  const count = useCollabFilesStore((s) => s.hostFolder?.count ?? null)
  const [libraryPath, setLibraryPath] = useState<string | null>(null)

  useEffect(() => {
    void resolveMediaLibraryPath().then(setLibraryPath)
  }, [])

  const folder = chosen ?? libraryPath
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-2">
        <FolderIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[0.8125rem] font-medium text-foreground">
            {t("collaboration.files.hostTitle")}
          </span>
          <span className="text-xs leading-relaxed text-muted-foreground">
            {t("collaboration.files.hostDescription")}
          </span>
          <span
            className="truncate text-xs text-foreground"
            title={folder ?? ""}
          >
            {folder ?? "—"}
            {chosen === null && ` · ${t("collaboration.files.default")}`}
            {count !== null &&
              ` · ${t("collaboration.files.count", { count })}`}
          </span>
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="xs"
          onClick={() =>
            void pickSharedFolder().then(
              (path) => path && useCollabStore.getState().setSharedFolder(path)
            )
          }
        >
          {t("collaboration.files.change")}
        </Button>
        {chosen !== null && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => useCollabStore.getState().setSharedFolder(null)}
          >
            {t("collaboration.files.useLibrary")}
          </Button>
        )}
        {folder && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void revealMediaLibraryFolder(folder)}
          >
            {t("collaboration.files.open")}
          </Button>
        )}
      </div>
    </div>
  )
}
