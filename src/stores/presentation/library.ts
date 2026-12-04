import type { StateCreator } from "zustand"
import { createDefaultPresentation } from "@/lib/slide-defaults"
import * as catalog from "@/lib/presentation/presentation-mutations"
import * as checks from "@/lib/check-selection"
import { newId } from "./internals"
import type { PresentationState } from "./types"

/**
 * The deck library: create / delete / duplicate / rename presentations, the
 * search query, library selection and checkbox multi-selection, the read-only
 * getters, and JSON import/export. Owns `presentations`, `searchQuery`,
 * `selectedPresentationId`, and `checkedPresentationIds`. Pure array/JSON transforms are delegated to
 * `lib/presentation/presentation-mutations`.
 */
export type LibrarySlice = Pick<
  PresentationState,
  | "presentations"
  | "searchQuery"
  | "selectedPresentationId"
  | "checkedPresentationIds"
  | "createPresentation"
  | "deletePresentation"
  | "deletePresentations"
  | "duplicatePresentation"
  | "renamePresentation"
  | "setSearchQuery"
  | "setSelectedPresentation"
  | "toggleCheckedPresentation"
  | "checkPresentationRange"
  | "checkAllPresentations"
  | "clearCheckedPresentations"
  | "getPresentationById"
  | "getSlide"
  | "exportPresentation"
  | "importPresentation"
  | "importParsedPresentation"
>

export const createLibrarySlice: StateCreator<
  PresentationState,
  [],
  [],
  LibrarySlice
> = (set, get) => ({
  presentations: [],
  searchQuery: "",
  selectedPresentationId: null,
  checkedPresentationIds: [],

  createPresentation: (name) => {
    const p = createDefaultPresentation(name)
    set((s) => ({ presentations: [...s.presentations, p] }))
    return p.id
  },

  deletePresentation: (id) => get().deletePresentations([id]),

  deletePresentations: (ids) => {
    if (ids.length === 0) return
    const doomed = new Set(ids)
    set((s) => {
      const editingDoomed =
        s.editingPresentationId !== null && doomed.has(s.editingPresentationId)
      return {
        presentations: s.presentations.filter((p) => !doomed.has(p.id)),
        selectedPresentationId:
          s.selectedPresentationId !== null &&
          doomed.has(s.selectedPresentationId)
            ? null
            : s.selectedPresentationId,
        checkedPresentationIds: s.checkedPresentationIds.filter(
          (c) => !doomed.has(c)
        ),
        editingPresentationId: editingDoomed ? null : s.editingPresentationId,
        draftPresentation: editingDoomed ? null : s.draftPresentation,
      }
    })
  },

  duplicatePresentation: (id) => {
    const original = get().presentations.find((p) => p.id === id)
    if (!original) return
    const dup = catalog.duplicatePresentation(original, newId, Date.now())
    set((s) => ({ presentations: [...s.presentations, dup] }))
  },

  renamePresentation: (id, name) =>
    set((s) => ({
      presentations: s.presentations.map((p) =>
        p.id === id ? { ...p, name, updatedAt: Date.now() } : p
      ),
    })),

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  setSelectedPresentation: (selectedPresentationId) =>
    set({ selectedPresentationId }),

  toggleCheckedPresentation: (id) =>
    set((s) => ({
      checkedPresentationIds: checks.toggleChecked(
        s.checkedPresentationIds,
        id
      ),
    })),

  checkPresentationRange: (visibleIds, anchorId, targetId) => {
    const next = checks.checkRange(
      get().checkedPresentationIds,
      visibleIds,
      anchorId,
      targetId
    )
    if (!next) return
    set({ checkedPresentationIds: next, selectedPresentationId: targetId })
  },

  checkAllPresentations: (visibleIds) =>
    set((s) => ({
      checkedPresentationIds: checks.checkAll(
        s.checkedPresentationIds,
        visibleIds
      ),
    })),

  clearCheckedPresentations: () => set({ checkedPresentationIds: [] }),

  getPresentationById: (id) => get().presentations.find((p) => p.id === id),

  getSlide: (presentationId, slideIndex) => {
    const p = get().presentations.find((pr) => pr.id === presentationId)
    return p?.slides[slideIndex]
  },

  exportPresentation: (id) => {
    const p = get().presentations.find((pr) => pr.id === id)
    if (!p) return null
    return catalog.exportToJson(p)
  },

  importPresentation: (json) => {
    const imported = catalog.importFromJson(json, newId, Date.now())
    if (!imported) return null
    set((s) => ({ presentations: [...s.presentations, imported] }))
    return imported.id
  },

  importParsedPresentation: (presentation) => {
    // Already a fully-formed Presentation (e.g. from the .pptx parser). Append
    // as-is; the parser is responsible for fresh IDs. Persistence happens
    // automatically via the store subscriber.
    set((s) => ({ presentations: [...s.presentations, presentation] }))
    return presentation.id
  },
})
