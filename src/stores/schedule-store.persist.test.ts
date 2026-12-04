import { afterEach, describe, expect, it, vi } from "vitest"

// A fake plugin-store that records every key written.
const { fakeStore } = vi.hoisted(() => ({
  fakeStore: {
    get: vi.fn(async () => undefined),
    set: vi.fn(async (_key: string, _value: unknown) => {}),
    save: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  },
}))
vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => fakeStore),
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(() => Promise.resolve()),
  emit: vi.fn(() => Promise.resolve()),
}))

import { hydrateSchedules, useScheduleStore } from "./schedule-store"

afterEach(() => vi.useRealTimers())

const writtenKeys = () => fakeStore.set.mock.calls.map((c) => c[0])

describe("schedule persistence", () => {
  it("sends the schedules only when they changed, not on navigation", async () => {
    await hydrateSchedules()
    vi.useFakeTimers()

    const id = useScheduleStore.getState().createSchedule("Sunday")
    await vi.advanceTimersByTimeAsync(600)
    expect(writtenKeys()).toContain("schedules")
    expect(fakeStore.save).toHaveBeenCalled()

    fakeStore.set.mockClear()
    fakeStore.save.mockClear()
    useScheduleStore.setState({ activeScheduleId: id, activeItemIndex: 3 })
    await vi.advanceTimersByTimeAsync(600)
    expect(writtenKeys()).toEqual(["activeScheduleId", "activeItemIndex"])
    expect(fakeStore.save).toHaveBeenCalledTimes(1)

    fakeStore.set.mockClear()
    useScheduleStore.getState().renameSchedule(id, "Sunday AM")
    await vi.advanceTimersByTimeAsync(600)
    expect(writtenKeys()).toContain("schedules")
  })
})
