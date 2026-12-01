import { describe, expect, it } from "vitest"

import type { CollabRole, DeviceRecord, GoLiveRule } from "@/types/collab"
import type { ActivityEntry, LiveAction } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import {
  ACTIVITY_LIMIT,
  appendActivity,
  captureOutput,
  decideLive,
  liveSummary,
  outputChanged,
  parseLiveRequest,
  type OutputFields,
} from "./live"
import { createDefaultPolicy, decideGoLive } from "./policy"

const shared: ServiceSchedule = {
  id: "s",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [
    { id: "h", type: "header", label: "Worship", order: 0 },
    {
      id: "song",
      type: "song",
      label: "Amazing Grace",
      order: 1,
      songId: "x",
    } as ServiceSchedule["items"][number],
  ],
}

const verse = {
  reference: "John 3:16",
  segments: [{ verseNumber: 16, text: "For God so loved the world" }],
}

const template = {
  id: "t",
  name: "Parking",
  style: "banner",
  position: "bottom",
  backgroundColor: "#000",
  textColor: "#fff",
  fontSize: 32,
  duration: 8000,
  animation: "fade",
}

describe("parseLiveRequest", () => {
  const req = (action: unknown) => ({ clientId: "c", ref: 1, action })

  it.each<[unknown, unknown]>([
    [
      { type: "item", scheduleId: "s", itemId: "song", slideIndex: 2 },
      { type: "item", scheduleId: "s", itemId: "song", slideIndex: 2 },
    ],
    [
      { type: "item", scheduleId: "s", itemId: "song" },
      { type: "item", scheduleId: "s", itemId: "song", slideIndex: null },
    ],
    [
      { type: "verse", verse },
      { type: "verse", verse },
    ],
    [
      { type: "visibility", blackout: true, other: 1 },
      { type: "visibility", blackout: true },
    ],
    [
      { type: "alert", template, message: "Car with lights on" },
      { type: "alert", template, message: "Car with lights on" },
    ],
  ])("accepts %j", (action, expected) => {
    expect(parseLiveRequest(req(action))).toEqual({
      clientId: "c",
      ref: 1,
      action: expected,
    })
  })

  it("keeps only the template fields it knows", () => {
    const parsed = parseLiveRequest(
      req({
        type: "alert",
        template: { ...template, iconUrl: "file:///etc/passwd", extra: 1 },
        message: "",
      })
    )
    expect(parsed?.action).toMatchObject({ type: "alert" })
    const t = (parsed!.action as { template: object }).template
    expect(t).not.toHaveProperty("iconUrl")
    expect(t).not.toHaveProperty("extra")
  })

  it.each([
    null,
    { type: "item", scheduleId: "s", itemId: "song", slideIndex: -1 },
    { type: "item", scheduleId: "s", itemId: "song", slideIndex: 1.5 },
    { type: "item", itemId: "song" },
    { type: "verse", verse: { reference: "x", segments: [] } },
    { type: "verse", verse: { reference: "x", segments: [{ text: 5 }] } },
    { type: "visibility" },
    { type: "alert", template: { ...template, fontSize: -1 }, message: "" },
    { type: "alert", template: { ...template, style: "giant" }, message: "" },
    {
      type: "alert",
      template: { ...template, duration: 1e12 },
      message: "",
    },
    { type: "takeOverTheWorld" },
  ])("rejects action %j", (action) => {
    expect(parseLiveRequest(req(action))).toBeNull()
  })

  it("needs a client id and a positive integer ref", () => {
    const action = { type: "visibility", clear: true }
    expect(parseLiveRequest({ clientId: "", ref: 1, action })).toBeNull()
    expect(parseLiveRequest({ clientId: "c", ref: 0, action })).toBeNull()
    expect(parseLiveRequest({ clientId: "c", ref: "1", action })).toBeNull()
  })
})

describe("liveSummary", () => {
  it("describes each kind of request", () => {
    expect(
      liveSummary(
        { type: "item", scheduleId: "s", itemId: "song", slideIndex: null },
        shared
      )
    ).toEqual({ category: "song", label: "Amazing Grace" })
    expect(liveSummary({ type: "verse", verse }, shared)).toEqual({
      category: "scripture",
      label: "John 3:16",
    })
    expect(
      liveSummary({ type: "visibility", blackout: true }, shared)
    ).toMatchObject({ category: "clear", visibility: "blackout" })
    expect(
      liveSummary({ type: "visibility", blackout: false }, shared)
    ).toMatchObject({ visibility: null })
  })

  it("is null for headers, missing items and other schedules", () => {
    for (const itemId of ["h", "gone"]) {
      expect(
        liveSummary(
          { type: "item", scheduleId: "s", itemId, slideIndex: null },
          shared
        )
      ).toBeNull()
    }
    expect(
      liveSummary(
        { type: "item", scheduleId: "other", itemId: "song", slideIndex: null },
        shared
      )
    ).toBeNull()
  })
})

describe("decideLive", () => {
  const device = (role: CollabRole, overrides: Partial<DeviceRecord> = {}) =>
    ({
      deviceId: "d",
      name: "d",
      userName: null,
      role,
      urgentPush: false,
      blocked: false,
      lastSeenAt: null,
      ...overrides,
    }) satisfies DeviceRecord

  const songItem: LiveAction = {
    type: "item",
    scheduleId: "s",
    itemId: "song",
    slideIndex: null,
  }

  it("follows decideGoLive across roles, rules and urgent push", () => {
    const roles: CollabRole[] = ["viewer", "editor", "operator", "cohost"]
    const rules: GoLiveRule[] = ["allowed", "approval", "blocked"]
    for (const role of roles)
      for (const rule of rules)
        for (const urgent of [false, true]) {
          const policy = {
            ...createDefaultPolicy("123456"),
            urgentPushEnabled: true,
            goLive: { ...createDefaultPolicy("1").goLive, song: rule },
          }
          const dev = device(role, { urgentPush: urgent })
          const expected = {
            allow: "apply",
            urgent: "urgent",
            request: "request",
            deny: "reject",
          }[decideGoLive(policy, dev, "song")]
          expect([
            role,
            rule,
            urgent,
            decideLive(policy, dev, songItem, shared).kind,
          ]).toEqual([role, rule, urgent, expected])
        }
  })

  it("refuses devices that can't go live before looking at the schedule", () => {
    const policy = createDefaultPolicy("123456")
    expect(
      decideLive(
        policy,
        device("editor"),
        { ...songItem, itemId: "gone" },
        shared
      )
    ).toEqual({ kind: "reject", reason: "not-allowed", summary: null })
    expect(decideLive(policy, undefined, songItem, shared)).toMatchObject({
      reason: "not-allowed",
    })
    expect(
      decideLive(
        policy,
        device("operator", { blocked: true }),
        songItem,
        shared
      )
    ).toMatchObject({ reason: "not-allowed" })
  })

  it("says when the item can't go live", () => {
    expect(
      decideLive(
        createDefaultPolicy("123456"),
        device("operator"),
        { ...songItem, itemId: "h" },
        shared
      )
    ).toEqual({ kind: "reject", reason: "unavailable", summary: null })
  })

  it("lets scripture straight through by default (the important verse)", () => {
    expect(
      decideLive(
        createDefaultPolicy("123456"),
        device("operator"),
        { type: "verse", verse },
        shared
      )
    ).toEqual({
      kind: "apply",
      summary: { category: "scripture", label: "John 3:16" },
    })
  })
})

describe("output capture", () => {
  const fields: OutputFields = {
    isLive: true,
    blackout: false,
    clearForeground: true,
    liveVerse: verse,
    liveVersePages: null,
    liveVersePageIndex: 0,
    liveSlide: null,
    liveMedia: null,
    liveWeb: null,
  }

  it("captures the audience output as plain data", () => {
    expect(captureOutput(fields)).toEqual({
      onAir: true,
      blackout: false,
      clear: true,
      verse,
      versePages: null,
      versePageIndex: 0,
      slide: null,
      media: null,
      web: null,
    })
  })

  it("notices only changes to output fields", () => {
    expect(outputChanged(fields, { ...fields })).toBe(false)
    expect(outputChanged(fields, { ...fields, liveVerse: { ...verse } })).toBe(
      true
    )
    expect(outputChanged(fields, { ...fields, blackout: true })).toBe(true)
  })
})

describe("appendActivity", () => {
  it("keeps the newest entries", () => {
    const entry = (n: number): ActivityEntry => ({
      id: String(n),
      at: n,
      name: "Ada",
      deviceId: null,
      summary: { category: "scripture", label: null },
      outcome: "applied",
    })
    let log: ActivityEntry[] = []
    for (let n = 0; n < ACTIVITY_LIMIT + 10; n++)
      log = appendActivity(log, entry(n))
    expect(log).toHaveLength(ACTIVITY_LIMIT)
    expect(log[0]!.id).toBe("10")
    expect(log.at(-1)!.id).toBe(String(ACTIVITY_LIMIT + 9))
  })
})
