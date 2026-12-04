import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { create } from "zustand"

import type { ScheduleItem, ServiceSchedule } from "@/types/schedule"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(() => Promise.resolve()),
  emit: vi.fn(() => Promise.resolve()),
}))

import { useScheduleStore } from "./schedule-store"
import type { ScheduleState } from "./schedule/types"
import { createNavigationSlice } from "./schedule/navigation"
import { createHistorySlice } from "./schedule/history"
import { createLegacyItemsSlice } from "./schedule/__fixtures__/legacy-items"
import { createLegacyScheduleCrudSlice } from "./schedule/__fixtures__/legacy-schedule-crud"

/**
 * Parity: routing schedule content changes through id-anchored ops
 * (`lib/collab/ops`) must leave the store in exactly the state the original
 * index-based slices did. Runs many seeded random action sequences against
 * both — the live store and a store built from frozen copies of the old
 * slices — with ids and the clock made deterministic, and compares the full
 * relevant state after every single step.
 */

const useLegacyStore = create<ScheduleState>()((...a) => ({
  ...createLegacyScheduleCrudSlice(...a),
  ...createLegacyItemsSlice(...a),
  ...createNavigationSlice(...a),
  // Not part of the parity comparison; present so the store is complete.
  ...createHistorySlice(...a),
  // Added after the legacy slices were frozen; not exercised by the parity run.
  updateItems: () => {},
}))

type Store = typeof useScheduleStore

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let uuidCounter = 0
const START = Date.UTC(2026, 10, 1)

function resetDeterminism() {
  uuidCounter = 0
  vi.setSystemTime(START)
}

function makeItem(n: number, kind: number): ScheduleItem {
  const id = `item-${n}`
  switch (kind % 3) {
    case 0:
      return {
        id,
        type: "scripture",
        label: `Verse ${n}`,
        order: 99,
        translationId: 1,
        bookNumber: 43,
        chapter: 3,
        verseStart: n,
        verseEnd: n,
        cachedReference: `John 3:${n}`,
        cachedText: "",
      }
    case 1:
      return { id, type: "header", label: `Header ${n}`, order: -1 }
    default:
      return {
        id,
        type: "song",
        label: `Song ${n}`,
        order: 7,
        songId: `song-${n}`,
      } as ScheduleItem
  }
}

type Action = (store: Store) => void

/**
 * Build one random action. Choices that depend on the current state (which
 * schedule, which item) are resolved against the store at run time; since
 * both stores must be in the same state for the test to pass, they resolve
 * identically.
 */
function randomAction(next: () => number, step: number): Action {
  const r = next()
  const pickInt = (min: number, max: number) =>
    min + Math.floor(next() * (max - min + 1))
  const pickSchedule = (s: ScheduleState): ServiceSchedule | undefined =>
    s.schedules.length === 0 || next() < 0.05
      ? undefined
      : s.schedules[Math.floor(next() * s.schedules.length)]
  const scheduleIdOf = (s: ScheduleState) =>
    pickSchedule(s)?.id ?? "missing-schedule"
  const pickItemId = (sc: ServiceSchedule | undefined) =>
    !sc || sc.items.length === 0 || next() < 0.1
      ? "missing-item"
      : sc.items[Math.floor(next() * sc.items.length)]!.id
  const kind = pickInt(0, 2)

  if (r < 0.08)
    return (st) => {
      st.getState().createSchedule(`S${step}`)
    }
  if (r < 0.12)
    return (st) => {
      st.getState().importSchedule({
        id: `imported-${step}`,
        name: `Imported ${step}`,
        createdAt: 1,
        updatedAt: 2,
        items: [makeItem(step * 100, 0), makeItem(step * 100 + 1, 1)],
      })
    }
  if (r < 0.15)
    return (st) => st.getState().deleteSchedule(scheduleIdOf(st.getState()))
  if (r < 0.19)
    return (st) =>
      st.getState().renameSchedule(scheduleIdOf(st.getState()), `R${step}`)
  if (r < 0.22)
    return (st) => st.getState().duplicateSchedule(scheduleIdOf(st.getState()))
  if (r < 0.26)
    return (st) => {
      const sc = pickSchedule(st.getState())
      st.getState().setActiveSchedule(sc?.id ?? null)
    }
  if (r < 0.3)
    return (st) =>
      st
        .getState()
        .setDeviceExcludedForService(
          scheduleIdOf(st.getState()),
          `dev-${kind}`,
          next() < 0.6
        )
  if (r < 0.45)
    return (st) => {
      st.getState().addItem(scheduleIdOf(st.getState()), makeItem(step, kind), {
        dedupe: false,
      })
    }
  if (r < 0.58)
    return (st) => {
      const sc = pickSchedule(st.getState())
      const len = sc?.items.length ?? 0
      st.getState().insertItemAt(
        sc?.id ?? "missing-schedule",
        makeItem(step, kind),
        pickInt(-len - 2, len + 2),
        { dedupe: false }
      )
    }
  if (r < 0.66)
    return (st) => {
      const sc = pickSchedule(st.getState())
      st.getState().removeItem(sc?.id ?? "missing-schedule", pickItemId(sc))
    }
  if (r < 0.7)
    return (st) => {
      const predicate =
        kind === 0
          ? undefined
          : (i: ScheduleItem) => i.type === (kind === 1 ? "header" : "song")
      st.getState().clearItems(scheduleIdOf(st.getState()), predicate)
    }
  if (r < 0.8)
    return (st) => {
      const sc = pickSchedule(st.getState())
      const patch =
        kind === 0
          ? { label: `L${step}` }
          : kind === 1
            ? { notes: `N${step}` }
            : { notes: undefined }
      st.getState().updateItem(
        sc?.id ?? "missing-schedule",
        pickItemId(sc),
        patch
      )
    }
  if (r < 0.92)
    return (st) => {
      const sc = pickSchedule(st.getState())
      if (!sc || sc.items.length === 0) return
      // Only indices that name an item: the old code corrupted the list
      // otherwise (see the dedicated test below).
      const len = sc.items.length
      const from = pickInt(-len, len - 1)
      st.getState().reorderItem(sc.id, from, pickInt(-len - 2, len + 2))
    }
  if (r < 0.96)
    return (st) => {
      const sc = pickSchedule(st.getState())
      st.getState().setSelectedItem(sc ? pickItemId(sc) : null)
    }
  return (st) => {
    const sc = st.getState().getActiveSchedule()
    const len = sc?.items.length ?? 0
    st.setState({
      activeItemIndex: len > 0 && next() < 0.8 ? pickInt(0, len - 1) : null,
    })
  }
}

function snapshot(store: Store) {
  const s = store.getState()
  return {
    schedules: s.schedules,
    activeScheduleId: s.activeScheduleId,
    activeItemIndex: s.activeItemIndex,
    selectedItemId: s.selectedItemId,
  }
}

function reset(store: Store) {
  store.setState({
    schedules: [],
    activeScheduleId: null,
    activeItemIndex: null,
    activeSlideIndex: null,
    selectedItemId: null,
  })
}

describe("schedule store ops parity", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(crypto, "randomUUID").mockImplementation(
      () =>
        `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1)
  const STEPS = 150

  it.each(SEEDS)(
    "matches the original slices step by step (seed %i)",
    (seed) => {
      const legacyNext = rng(seed)
      const opsNext = rng(seed)
      reset(useLegacyStore)
      reset(useScheduleStore)

      // Run the two stores in lockstep, each with its own identical PRNG
      // stream, uuid counter and clock, comparing after every step.
      let legacyUuid = 0
      let opsUuid = 0
      let legacyTime = START
      let opsTime = START
      for (let step = 0; step < STEPS; step++) {
        uuidCounter = legacyUuid
        vi.setSystemTime(legacyTime)
        randomAction(legacyNext, step)(useLegacyStore)
        legacyUuid = uuidCounter
        legacyTime += 1000

        uuidCounter = opsUuid
        vi.setSystemTime(opsTime)
        randomAction(opsNext, step)(useScheduleStore)
        opsUuid = uuidCounter
        opsTime += 1000

        expect({ step, ...snapshot(useScheduleStore) }).toEqual({
          step,
          ...snapshot(useLegacyStore),
        })
      }
    }
  )

  it("exercises every action kind with non-trivial schedules", () => {
    // Guard against a grid that silently stops covering things: after one
    // seeded run, there must be schedules with several items in them.
    resetDeterminism()
    reset(useScheduleStore)
    const next = rng(7)
    for (let step = 0; step < STEPS; step++) {
      randomAction(next, step)(useScheduleStore)
    }
    const sizes = useScheduleStore
      .getState()
      .schedules.map((s) => s.items.length)
    expect(sizes.length).toBeGreaterThan(1)
    expect(Math.max(...sizes)).toBeGreaterThan(3)
  })

  it("makes a reorder from an index that names no item a no-op", () => {
    resetDeterminism()
    reset(useScheduleStore)
    const store = useScheduleStore.getState()
    const id = store.createSchedule("Sunday")
    store.addItem(id, makeItem(1, 0), { dedupe: false })
    store.addItem(id, makeItem(2, 1), { dedupe: false })
    const before = useScheduleStore.getState().schedules

    store.reorderItem(id, 5, 0)

    // The original spliced `undefined` into the list here.
    expect(useScheduleStore.getState().schedules).toBe(before)
  })
})
