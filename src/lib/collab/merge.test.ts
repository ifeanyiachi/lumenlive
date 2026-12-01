import { describe, expect, it } from "vitest"

import type { ServiceSchedule } from "@/types/schedule"

import {
  detachSessionSchedules,
  isFollowing,
  mergeSessionSchedule,
  restorableSchedules,
  sessionScheduleId,
} from "./merge"

const host = { hostId: "h1", hostName: "Main Hall" }

function schedule(
  id: string,
  overrides: Partial<ServiceSchedule> = {}
): ServiceSchedule {
  return {
    id,
    name: id,
    createdAt: 0,
    updatedAt: 0,
    items: [{ id: `${id}-item`, type: "header", label: id, order: 0 }],
    ...overrides,
  }
}

describe("mergeSessionSchedule", () => {
  it("adds the session schedule alongside the collaborator's own", () => {
    const own = [schedule("mine")]
    const { schedules, sessionScheduleId: id } = mergeSessionSchedule(
      own,
      schedule("sunday"),
      host,
      10
    )
    expect(id).toBe(sessionScheduleId("h1", "sunday"))
    expect(schedules.map((s) => s.id)).toEqual(["mine", id])
    expect(schedules[0]).toBe(own[0])
    expect(schedules[1]!.collab).toEqual({
      hostId: "h1",
      hostName: "Main Hall",
      state: "following",
    })
  })

  it("never collides with a local schedule that has the host's id", () => {
    const own = [schedule("sunday", { name: "My own Sunday" })]
    const { schedules } = mergeSessionSchedule(own, schedule("sunday"), host, 1)
    expect(schedules).toHaveLength(2)
    expect(schedules[0]!.name).toBe("My own Sunday")
  })

  it("updates the same entry in place on later snapshots and rejoins", () => {
    let { schedules } = mergeSessionSchedule(
      [schedule("a"), schedule("b")],
      schedule("sunday"),
      host,
      1
    )
    schedules = [...schedules, schedule("c")]
    const updated = mergeSessionSchedule(
      schedules,
      schedule("sunday", { name: "Renamed" }),
      host,
      2
    ).schedules
    expect(updated.map((s) => s.name)).toEqual(["a", "b", "Renamed", "c"])

    // Leave (copy), then rejoin: following again, still one entry.
    const left = detachSessionSchedules(updated, "h1", 3)
    const rejoined = mergeSessionSchedule(left, schedule("sunday"), host, 4)
    expect(rejoined.schedules).toHaveLength(4)
    expect(isFollowing(rejoined.schedules[2])).toBe(true)
  })

  it("strips host-only data", () => {
    const { schedules } = mergeSessionSchedule(
      [],
      schedule("sunday", {
        excludedDeviceIds: ["dev"],
        collab: { hostId: "x", hostName: "x", state: "copied" },
      }),
      host,
      1
    )
    expect(schedules[0]).not.toHaveProperty("excludedDeviceIds")
    expect(schedules[0]!.collab!.hostId).toBe("h1")
  })

  it("keeps the schedule the host switched away from as a copy", () => {
    const first = mergeSessionSchedule([], schedule("sunday"), host, 1)
    const second = mergeSessionSchedule(
      first.schedules,
      schedule("midweek"),
      host,
      5
    )
    const [old, current] = second.schedules
    expect(old!.collab).toMatchObject({ state: "copied", copiedAt: 5 })
    expect(isFollowing(current)).toBe(true)
  })

  it("detaches when the host closes its schedule", () => {
    const first = mergeSessionSchedule([], schedule("sunday"), host, 1)
    const closed = mergeSessionSchedule(first.schedules, null, host, 9)
    expect(closed.sessionScheduleId).toBeNull()
    expect(closed.schedules[0]!.collab).toMatchObject({
      state: "copied",
      copiedAt: 9,
    })
  })
})

describe("detachSessionSchedules", () => {
  it("only touches following schedules of the given host", () => {
    const list = [
      schedule("mine"),
      schedule("a", {
        collab: { hostId: "h1", hostName: "", state: "following" },
      }),
      schedule("b", {
        collab: { hostId: "h2", hostName: "", state: "following" },
      }),
    ]
    const next = detachSessionSchedules(list, "h1", 7)
    expect(next[0]).toBe(list[0])
    expect(next[1]!.collab!.state).toBe("copied")
    expect(next[2]).toBe(list[2])
    expect(detachSessionSchedules(list, null, 7)[2]!.collab!.state).toBe(
      "copied"
    )
  })

  it("returns the same array when nothing is following", () => {
    const list = [schedule("mine")]
    expect(detachSessionSchedules(list, null, 1)).toBe(list)
  })
})

describe("restorableSchedules", () => {
  const following = (id: string) =>
    schedule(id, {
      collab: { hostId: "h1", hostName: "Main Hall", state: "following" },
    })

  it("never replaces a schedule that is following a host right now", () => {
    const existing = [following("live"), schedule("mine")]
    const incoming = [schedule("live"), schedule("mine"), schedule("new")]
    expect(
      restorableSchedules(existing, incoming, 5).map((sc) => sc.id)
    ).toEqual(["mine", "new"])
  })

  it("brings back a schedule saved while following as a copy", () => {
    const [restored] = restorableSchedules([], [following("old")], 7)
    expect(restored!.collab).toEqual({
      hostId: "h1",
      hostName: "Main Hall",
      state: "copied",
      copiedAt: 7,
    })
    expect(isFollowing(restored)).toBe(false)
  })
})
