import { memo, useCallback, useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { ChevronsUpDownIcon } from "lucide-react"
import { cn } from "@/lib/utils"
import { chapterNumbers, scorePickerOption } from "@/lib/bible/reference-picker"
import { useBibleStore } from "@/stores"
import type { Book, Translation, Verse } from "@/types"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { TranslationSelect } from "@/components/panels/search/translation-select"

type PickerId = "book" | "chapter" | "verse"

export interface ReferencePickerProps {
  books: Book[]
  translations: Translation[]
  activeTranslationId: number
  selectedBook: Book | null
  chapter: number
  /** The loaded chapter's verses — the verse picker's options. */
  currentChapter: Verse[]
  effectiveSelectedVerseId: number | null
  onBookChange: (book: Book) => void
  onChapterChange: (chapter: number) => void
}

/**
 * Book-search "dropdowns" mode: three searchable pickers (Book / Chapter / Verse)
 * in place of the typed quick-nav field. Picking a book or chapter only browses
 * (the verse list below updates, nothing is selected or staged); picking a verse
 * navigates through `pendingNavigation`, exactly like a completed quick-nav
 * reference. Each pick opens the next picker so a reference is three quick
 * search-and-Enter steps.
 */
export const ReferencePicker = memo(function ReferencePicker({
  books,
  translations,
  activeTranslationId,
  selectedBook,
  chapter,
  currentChapter,
  effectiveSelectedVerseId,
  onBookChange,
  onChapterChange,
}: ReferencePickerProps) {
  const { t } = useTranslation("panels")
  const [openPicker, setOpenPicker] = useState<PickerId | null>(null)

  // Open the next picker a frame later: the closing popover restores focus to
  // its trigger on close, which would otherwise immediately dismiss the next one.
  const advanceTo = useCallback((next: PickerId) => {
    setOpenPicker(null)
    requestAnimationFrame(() => setOpenPicker(next))
  }, [])

  const bookNumber = selectedBook?.book_number
  const chapters = useMemo(
    () => (bookNumber ? chapterNumbers(bookNumber) : []),
    [bookNumber]
  )
  // Ignore a stale chapter still in the store while the newly picked one loads,
  // so the verse picker never offers the previous chapter's verses.
  const verses = useMemo(
    () =>
      currentChapter.filter(
        (v) => v.book_number === bookNumber && v.chapter === chapter
      ),
    [currentChapter, bookNumber, chapter]
  )
  const selectedVerseNumber = verses.find(
    (v) => v.id === effectiveSelectedVerseId
  )?.verse

  const handleVerse = useCallback((verse: Verse) => {
    setOpenPicker(null)
    useBibleStore.getState().setPendingNavigation({
      bookNumber: verse.book_number,
      chapter: verse.chapter,
      verse: verse.verse,
    })
  }, [])

  const setOpen = (id: PickerId) => (open: boolean) =>
    setOpenPicker(open ? id : null)

  return (
    <div
      data-tour="reference-picker"
      className="flex flex-1 items-center gap-1.5 pr-3"
    >
      <Picker
        open={openPicker === "book"}
        onOpenChange={setOpen("book")}
        triggerLabel={selectedBook?.name ?? t("search.picker.book")}
        ariaLabel={t("search.picker.book")}
        placeholder={t("search.picker.searchBook")}
        emptyText={t("search.picker.noResults")}
        className="min-w-0 flex-[3]"
        contentClassName="w-56"
      >
        {books.map((book) => (
          <CommandItem
            key={book.book_number}
            value={book.name}
            keywords={[book.abbreviation]}
            data-checked={book.book_number === bookNumber}
            onSelect={() => {
              if (book.book_number !== bookNumber) onBookChange(book)
              advanceTo("chapter")
            }}
          >
            {book.name}
          </CommandItem>
        ))}
      </Picker>

      <Picker
        open={openPicker === "chapter"}
        onOpenChange={setOpen("chapter")}
        triggerLabel={
          selectedBook ? String(chapter) : t("search.picker.chapter")
        }
        ariaLabel={t("search.picker.chapter")}
        placeholder={t("search.picker.searchChapter")}
        emptyText={t("search.picker.noResults")}
        disabled={!selectedBook}
        className="min-w-14 flex-[2]"
        contentClassName="w-36"
      >
        {chapters.map((n) => (
          <CommandItem
            key={n}
            value={String(n)}
            data-checked={n === chapter}
            onSelect={() => {
              if (n !== chapter) onChapterChange(n)
              advanceTo("verse")
            }}
          >
            {n}
          </CommandItem>
        ))}
      </Picker>

      <Picker
        open={openPicker === "verse"}
        onOpenChange={setOpen("verse")}
        triggerLabel={
          selectedVerseNumber !== undefined
            ? String(selectedVerseNumber)
            : t("search.picker.verse")
        }
        ariaLabel={t("search.picker.verse")}
        placeholder={t("search.picker.searchVerse")}
        emptyText={t("search.picker.noResults")}
        disabled={verses.length === 0}
        className="min-w-14 flex-[2]"
        contentClassName="w-72"
      >
        {verses.map((verse) => (
          <CommandItem
            key={verse.id}
            value={String(verse.verse)}
            keywords={[verse.text]}
            data-checked={verse.verse === selectedVerseNumber}
            onSelect={() => handleVerse(verse)}
            className="items-start"
          >
            <span className="w-6 shrink-0 text-right font-semibold text-primary">
              {verse.verse}
            </span>
            <span className="line-clamp-1 flex-1 text-xs text-muted-foreground">
              {verse.text}
            </span>
          </CommandItem>
        ))}
      </Picker>

      <TranslationSelect
        translations={translations}
        activeTranslationId={activeTranslationId}
      />
    </div>
  )
})

/** One searchable dropdown: a trigger button + a cmdk list in a popover. */
function Picker({
  open,
  onOpenChange,
  triggerLabel,
  ariaLabel,
  placeholder,
  emptyText,
  disabled,
  className,
  contentClassName,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  triggerLabel: string
  ariaLabel: string
  placeholder: string
  emptyText: string
  disabled?: boolean
  className?: string
  contentClassName?: string
  children: ReactNode
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          className={cn(
            "flex h-7 items-center justify-between gap-1 rounded-md border border-input bg-background px-2 text-xs transition-colors hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50",
            className
          )}
        >
          <span className="truncate">{triggerLabel}</span>
          <ChevronsUpDownIcon className="size-3 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn("gap-0 p-0", contentClassName)}
      >
        <Command filter={scorePickerOption}>
          <CommandInput placeholder={placeholder} className="text-xs" />
          <CommandList>
            <CommandEmpty className="py-4 text-xs text-muted-foreground">
              {emptyText}
            </CommandEmpty>
            {children}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
