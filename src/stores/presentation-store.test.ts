import { beforeEach, describe, expect, it, vi } from "vitest"

// The store module transitively imports the tauri plugin-store adapter; stub it
// so importing the store never touches native Tauri APIs.
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => ({
    get: vi.fn(async () => undefined),
    set: vi.fn(async () => {}),
    save: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  })),
}))

async function freshStore() {
  vi.resetModules()
  const mod = await import("./presentation-store")
  return mod.usePresentationStore
}

describe("presentation store — deck & slide flow", () => {
  beforeEach(() => vi.resetModules())

  it("create, duplicate, and start editing a presentation", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Sermon")
    expect(useStore.getState().presentations).toHaveLength(1)

    useStore.getState().duplicatePresentation(id)
    const [, dup] = useStore.getState().presentations
    expect(dup.name).toBe("Sermon (Copy)")
    expect(dup.id).not.toBe(id)

    useStore.getState().startEditing(id)
    expect(useStore.getState().draftPresentation?.id).toBe(id)
  })

  it("discardDraft clears the closed draft's undo/redo history", async () => {
    const useStore = await freshStore()
    const internals = await import("./presentation/internals")
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addElement()
    const draft = useStore.getState().draftPresentation!

    useStore.getState().discardDraft()
    expect(useStore.getState().draftPresentation).toBeNull()
    expect(internals.applyUndo(draft)).toBeNull()
    expect(internals.applyRedo(draft)).toBeNull()
  })

  it("addSlide selects the new slide; removeSlide guards the last slide", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)

    useStore.getState().addSlide()
    expect(useStore.getState().draftPresentation!.slides).toHaveLength(2)
    expect(useStore.getState().activeSlideIndex).toBe(1)

    useStore.getState().removeSlide(1)
    expect(useStore.getState().draftPresentation!.slides).toHaveLength(1)

    // Cannot remove the final remaining slide.
    useStore.getState().removeSlide(0)
    expect(useStore.getState().draftPresentation!.slides).toHaveLength(1)
  })

  it("duplicateSlide inserts a re-id'd copy after the source", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    const srcId = useStore.getState().draftPresentation!.slides[0].id

    useStore.getState().duplicateSlide(0)
    const deck = useStore.getState().draftPresentation!
    expect(deck.slides).toHaveLength(2)
    expect(deck.slides[1].id).not.toBe(srcId)
    expect(useStore.getState().activeSlideIndex).toBe(1)
  })

  it("adds an element and undo/redo restores it", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    const before =
      useStore.getState().draftPresentation!.slides[0].elements.length

    useStore.getState().addElement()
    const added = useStore.getState()
    expect(added.draftPresentation!.slides[0].elements).toHaveLength(before + 1)
    const newElId = added.selectedElementId
    expect(
      added.draftPresentation!.slides[0].elements.some((e) => e.id === newElId)
    ).toBe(true)

    useStore.getState().undo()
    expect(
      useStore.getState().draftPresentation!.slides[0].elements
    ).toHaveLength(before)

    useStore.getState().redo()
    expect(
      useStore.getState().draftPresentation!.slides[0].elements
    ).toHaveLength(before + 1)
  })

  it("reorders element stacking and no-ops at the boundary", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addElement()
    useStore.getState().addElement()
    const els = useStore.getState().draftPresentation!.slides[0].elements
    const firstId = els[0].id

    useStore.getState().moveElementToTop(firstId)
    const after = useStore.getState().draftPresentation!.slides[0].elements
    expect(after[after.length - 1].id).toBe(firstId)

    // Already last → no-op (no throw, array unchanged in order).
    const snapshot = useStore
      .getState()
      .draftPresentation!.slides[0].elements.map((e) => e.id)
    useStore.getState().moveElementToTop(firstId)
    expect(
      useStore.getState().draftPresentation!.slides[0].elements.map((e) => e.id)
    ).toEqual(snapshot)
  })

  it("removeElement reselects when the removed element was selected", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addElement()
    const selId = useStore.getState().selectedElementId!

    useStore.getState().removeElement(selId)
    const after = useStore.getState()
    expect(
      after.draftPresentation!.slides[0].elements.some((e) => e.id === selId)
    ).toBe(false)
    expect(after.selectedElementId).not.toBe(selId)
  })

  it("updateDraftElementsBatch applies a distinct patch to each element in one commit", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addElement()
    const aId = useStore.getState().selectedElementId!
    useStore.getState().addElement()
    const bId = useStore.getState().selectedElementId!

    const before = useStore.getState().draftPresentation
    useStore
      .getState()
      .updateDraftElementsBatch({ [aId]: { x: 5 }, [bId]: { y: 7 } })
    const after = useStore.getState().draftPresentation!

    const els = after.slides[0].elements
    expect(els.find((e) => e.id === aId)!.x).toBe(5)
    expect(els.find((e) => e.id === bId)!.y).toBe(7)
    expect(after).not.toBe(before) // one new presentation reference, not N
  })

  it("coalesces rapid updateDraftSlide edits into a single undo snapshot", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1000)
    try {
      const useStore = await freshStore()
      const id = useStore.getState().createPresentation("Deck")
      useStore.getState().startEditing(id)
      const originalName = useStore.getState().draftPresentation!.slides[0].name

      // Three edits within one debounce window (identical timestamp).
      useStore.getState().updateDraftSlide({ name: "A" })
      useStore.getState().updateDraftSlide({ name: "B" })
      useStore.getState().updateDraftSlide({ name: "C" })
      expect(useStore.getState().draftPresentation!.slides[0].name).toBe("C")

      // Only one snapshot (before "A") was taken, so a single undo jumps all the
      // way back to the original — not to the intermediate "B".
      useStore.getState().undo()
      expect(useStore.getState().draftPresentation!.slides[0].name).toBe(
        originalName
      )
    } finally {
      nowSpy.mockRestore()
    }
  })

  it("applyBackgroundToAllSlides copies the active background in one undo step", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addSlide()
    useStore.getState().addSlide()
    const before = useStore
      .getState()
      .draftPresentation!.slides.map((s) => s.background)

    useStore.getState().setActiveSlideIndex(1)
    useStore.getState().updateDraftSlide({
      background: { type: "solid", color: "#abcdef" },
    })
    useStore.getState().applyBackgroundToAllSlides()

    for (const s of useStore.getState().draftPresentation!.slides) {
      expect(s.background).toEqual({ type: "solid", color: "#abcdef" })
    }

    // One undo reverts every other slide; the active slide keeps its edit.
    useStore.getState().undo()
    const slides = useStore.getState().draftPresentation!.slides
    expect(slides[0].background).toEqual(before[0])
    expect(slides[2].background).toEqual(before[2])
    expect(slides[1].background).toEqual({ type: "solid", color: "#abcdef" })
  })

  it("updates a non-active slide without applying the patch to the active slide", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addSlide()
    useStore.getState().setActiveSlideIndex(0)

    useStore.getState().updateDraftSlideAt(1, {
      transition: { type: "fade", duration: 800 },
    })

    const draft = useStore.getState().draftPresentation!
    expect(useStore.getState().activeSlideIndex).toBe(0)
    expect(draft.slides[0].transition).toBeUndefined()
    expect(draft.slides[1].transition).toEqual({ type: "fade", duration: 800 })

    useStore.getState().saveDraft()
    expect(
      useStore.getState().getPresentationById(id)!.slides[1].transition
    ).toEqual({ type: "fade", duration: 800 })
  })

  it("clears text builds and entry animations when switched back to none", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    const element = useStore.getState().draftPresentation!.slides[0].elements[0]

    useStore.getState().updateDraftElement(element.id, {
      textBuild: { type: "line-by-line", duration: 300, delay: 0 },
      animation: {
        entry: {
          type: "fade",
          duration: 500,
          delay: 0,
          easing: "ease-out",
        },
      },
    })
    useStore.getState().updateDraftElement(element.id, {
      textBuild: undefined,
      animation: undefined,
    })

    const savedElement =
      useStore.getState().draftPresentation!.slides[0].elements[0]
    if (savedElement.type !== "text") throw new Error("expected text element")
    expect(savedElement.textBuild).toBeUndefined()
    expect(savedElement.animation).toBeUndefined()

    useStore.getState().saveDraft()
    const exported = JSON.parse(useStore.getState().exportPresentation(id)!)
      .slides[0].elements[0]
    expect(exported.textBuild).toBeUndefined()
    expect(exported.animation).toBeUndefined()
  })

  it("export/import round-trips a presentation with fresh ids", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Original")
    const json = useStore.getState().exportPresentation(id)!
    expect(json).toBeTruthy()

    const importedId = useStore.getState().importPresentation(json)!
    expect(importedId).not.toBe(id)
    const imported = useStore.getState().getPresentationById(importedId)!
    expect(imported.name).toBe("Original (Imported)")
    expect(useStore.getState().importPresentation("garbage")).toBeNull()
  })
})

describe("presentation store — inline text editing", () => {
  beforeEach(() => vi.resetModules())

  it("beginTextEdit selects the element and marks it as the edit target", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    const elId = useStore.getState().draftPresentation!.slides[0].elements[0].id

    useStore.getState().beginTextEdit(elId)
    const s = useStore.getState()
    expect(s.editingTextElementId).toBe(elId)
    expect(s.selectedElementId).toBe(elId)
    expect(s.selectedElementIds).toEqual([])
  })

  it("commitTextEdit writes the new text, clears the target, and is one undo step", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    const el = useStore.getState().draftPresentation!.slides[0].elements[0] as {
      id: string
      type: string
      text: string
    }
    const original = el.text

    useStore.getState().beginTextEdit(el.id)
    useStore.getState().commitTextEdit(el.id, "Amazing Grace")

    const committed = useStore.getState()
    expect(committed.editingTextElementId).toBeNull()
    expect(
      (committed.draftPresentation!.slides[0].elements[0] as { text: string })
        .text
    ).toBe("Amazing Grace")

    useStore.getState().undo()
    expect(
      (
        useStore.getState().draftPresentation!.slides[0].elements[0] as {
          text: string
        }
      ).text
    ).toBe(original)

    useStore.getState().redo()
    expect(
      (
        useStore.getState().draftPresentation!.slides[0].elements[0] as {
          text: string
        }
      ).text
    ).toBe("Amazing Grace")
  })

  it("commitTextEdit with unchanged text is a no-op that still clears the target", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    // A prior real edit gives the undo stack a known top-of-stack to detect a
    // phantom snapshot from an unchanged commit.
    useStore.getState().addElement()
    const el = useStore.getState().draftPresentation!.slides[0].elements[0] as {
      id: string
      text: string
    }
    const elementCount =
      useStore.getState().draftPresentation!.slides[0].elements.length

    useStore.getState().beginTextEdit(el.id)
    useStore.getState().commitTextEdit(el.id, el.text) // unchanged

    expect(useStore.getState().editingTextElementId).toBeNull()

    // No snapshot was pushed for the unchanged commit, so one undo unwinds the
    // addElement fully rather than a no-op text snapshot.
    useStore.getState().undo()
    expect(
      useStore.getState().draftPresentation!.slides[0].elements
    ).toHaveLength(elementCount - 1)
  })

  it("cancelTextEdit clears the target without changing text", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    const el = useStore.getState().draftPresentation!.slides[0].elements[0] as {
      id: string
      text: string
    }
    const original = el.text

    useStore.getState().beginTextEdit(el.id)
    useStore.getState().cancelTextEdit()

    expect(useStore.getState().editingTextElementId).toBeNull()
    expect(
      (
        useStore.getState().draftPresentation!.slides[0].elements[0] as {
          text: string
        }
      ).text
    ).toBe(original)
  })

  it("navigating slides clears an open inline edit", async () => {
    const useStore = await freshStore()
    const id = useStore.getState().createPresentation("Deck")
    useStore.getState().startEditing(id)
    useStore.getState().addSlide()
    const elId = useStore.getState().draftPresentation!.slides[0].elements[0].id

    useStore.getState().setActiveSlideIndex(0)
    useStore.getState().beginTextEdit(elId)
    expect(useStore.getState().editingTextElementId).toBe(elId)

    useStore.getState().setActiveSlideIndex(1)
    expect(useStore.getState().editingTextElementId).toBeNull()
  })
})

describe("presentation store — scripted undo/redo + batch parity", () => {
  beforeEach(() => vi.resetModules())

  // Drives a fixed sequence of mutations through the composed (sliced) store and
  // asserts the exact draft state at each checkpoint — a regression guard that
  // the slice split preserves the undo/redo + batch-edit semantics byte-for-byte,
  // including the subtle interaction where updateDraftElementsBatch records NO
  // snapshot (so the first undo jumps past it to the pre-`c` snapshot), yet redo
  // still restores the batched positions from the redo stack.
  it("replays a mutation script with deterministic state at each step", async () => {
    // Advance time past the 300ms debounce window between discrete edits so each
    // structural mutation records its own undo snapshot (not coalesced).
    let t = 1000
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (t += 500))
    try {
      const useStore = await freshStore()
      const id = useStore.getState().createPresentation("Deck")
      useStore.getState().startEditing(id)
      const els = () =>
        useStore.getState().draftPresentation!.slides[0].elements
      const byId = (pid: string) => els().find((e) => e.id === pid)
      const has = (pid: string) => els().some((e) => e.id === pid)
      const base = els().length

      // Add three elements → three undo snapshots (S0=base, S1=+a, S2=+a,b).
      useStore.getState().addElement()
      const aId = useStore.getState().selectedElementId!
      const aOrigX = byId(aId)!.x
      useStore.getState().addElement()
      const bId = useStore.getState().selectedElementId!
      useStore.getState().addElement()
      const cId = useStore.getState().selectedElementId!
      expect(els()).toHaveLength(base + 3)

      // Batch-move a and c in a single commit — no undo snapshot pushed.
      const beforeBatch = useStore.getState().draftPresentation
      useStore
        .getState()
        .updateDraftElementsBatch({ [aId]: { x: 11 }, [cId]: { y: 22 } })
      expect(useStore.getState().draftPresentation).not.toBe(beforeBatch) // one rebuild, not N
      expect(byId(aId)!.x).toBe(11)
      expect(byId(cId)!.y).toBe(22)

      // Undo #1: the batch left no snapshot, so this pops S2 (taken before `c`) —
      // `c` disappears and the batched positions revert with it.
      useStore.getState().undo()
      expect(els()).toHaveLength(base + 2)
      expect(has(cId)).toBe(false)
      expect(byId(aId)!.x).toBe(aOrigX)

      // Undo #2/#3 peel back to just `a`, then to the base slide.
      useStore.getState().undo()
      expect(has(bId)).toBe(false)
      expect(els()).toHaveLength(base + 1)
      useStore.getState().undo()
      expect(has(aId)).toBe(false)
      expect(els()).toHaveLength(base)

      // Redo #1/#2 re-add `a` then `b`.
      useStore.getState().redo()
      expect(has(aId)).toBe(true)
      useStore.getState().redo()
      expect(has(bId)).toBe(true)

      // Redo #3 restores the batched frame from the redo stack — `c` returns and
      // both batched positions come back.
      useStore.getState().redo()
      expect(els()).toHaveLength(base + 3)
      expect(byId(aId)!.x).toBe(11)
      expect(byId(cId)!.y).toBe(22)
    } finally {
      nowSpy.mockRestore()
    }
  })
})

describe("presentation store — checkbox multi-selection", () => {
  beforeEach(() => vi.resetModules())

  it("toggle, shift-range, select-all and clear", async () => {
    const useStore = await freshStore()
    const [a, b, c, d] = ["A", "B", "C", "D"].map((n) =>
      useStore.getState().createPresentation(n)
    )
    const visible = [a, b, c, d]

    useStore.getState().toggleCheckedPresentation(b)
    expect(useStore.getState().checkedPresentationIds).toEqual([b])

    // Shift-click range from the anchor also moves the selection to the target.
    useStore.getState().checkPresentationRange(visible, b, d)
    expect([...useStore.getState().checkedPresentationIds].sort()).toEqual(
      [b, c, d].sort()
    )
    expect(useStore.getState().selectedPresentationId).toBe(d)

    useStore.getState().toggleCheckedPresentation(c)
    expect(useStore.getState().checkedPresentationIds).not.toContain(c)

    useStore.getState().checkAllPresentations(visible)
    expect(useStore.getState().checkedPresentationIds).toHaveLength(4)

    useStore.getState().clearCheckedPresentations()
    expect(useStore.getState().checkedPresentationIds).toEqual([])
  })

  it("bulk delete drops the decks and any selection/draft pointing at them", async () => {
    const useStore = await freshStore()
    const [a, b, c] = ["A", "B", "C"].map((n) =>
      useStore.getState().createPresentation(n)
    )
    useStore.getState().setSelectedPresentation(a)
    useStore.getState().startEditing(b)
    useStore.getState().checkAllPresentations([a, b, c])

    useStore.getState().deletePresentations([a, b])

    const s = useStore.getState()
    expect(s.presentations.map((p) => p.id)).toEqual([c])
    expect(s.checkedPresentationIds).toEqual([c])
    expect(s.selectedPresentationId).toBeNull()
    expect(s.editingPresentationId).toBeNull()
    expect(s.draftPresentation).toBeNull()
  })
})
