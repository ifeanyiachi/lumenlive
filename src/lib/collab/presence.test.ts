import { describe, expect, it } from "vitest"

import type { Participant, SessionPresence } from "@/types/collab-session"

import {
  indexPresence,
  initials,
  parsePresenceUpdate,
  participantName,
} from "./presence"

describe("parsePresenceUpdate", () => {
  it("accepts well-formed updates and defaults takeOver to false", () => {
    expect(
      parsePresenceUpdate({
        clientId: "c",
        viewingItemId: "a",
        editingItemId: null,
      })
    ).toEqual({
      clientId: "c",
      viewingItemId: "a",
      editingItemId: null,
      takeOver: false,
    })
    expect(
      parsePresenceUpdate({ clientId: "c", takeOver: true })
    ).toMatchObject({
      viewingItemId: null,
      editingItemId: null,
      takeOver: true,
    })
  })

  it.each([
    null,
    [],
    {},
    { clientId: "" },
    { clientId: "c", viewingItemId: 5 },
    { clientId: "c", editingItemId: "" },
    { clientId: "x".repeat(201) },
  ])("rejects %j", (raw) => {
    expect(parsePresenceUpdate(raw)).toBeNull()
  })
})

describe("names", () => {
  it("prefers the signed-in name", () => {
    expect(participantName("Ada Obi", "MEDIA-PC")).toBe("Ada Obi")
    expect(participantName("  ", "MEDIA-PC")).toBe("MEDIA-PC")
    expect(participantName(null, "MEDIA-PC")).toBe("MEDIA-PC")
  })

  it("makes one- or two-letter initials", () => {
    expect(initials("Ada Obi")).toBe("AO")
    expect(initials("Ada Grace Obi")).toBe("AO")
    expect(initials("media")).toBe("ME")
    expect(initials("")).toBe("?")
  })
})

describe("indexPresence", () => {
  const p = (
    id: string,
    viewing: string | null,
    isHost = false
  ): Participant => ({
    id,
    name: id.toUpperCase(),
    isHost,
    viewingItemId: viewing,
  })

  const presence = (
    participants: Participant[],
    locks: SessionPresence["locks"] = []
  ): SessionPresence => ({
    scheduleId: "s",
    participants,
    locks,
    editing: { mode: "collaborators", liveMode: "locked", serviceLive: false },
  })

  it("groups others by item and leaves this machine out", () => {
    const index = indexPresence(
      presence([
        p("host", "a", true),
        p("ada", "a"),
        p("me", "a"),
        p("ben", null),
      ]),
      "me"
    )
    expect(Object.keys(index)).toEqual(["a"])
    expect(index.a!.viewers.map((v) => v.id)).toEqual(["host", "ada"])
    expect(index.a!.lock).toBeNull()
  })

  it("shows a lock holder as the editor, not also as a viewer", () => {
    const lock = {
      itemId: "a",
      holderId: "ada",
      holderName: "ADA",
      since: 0,
      refreshedAt: 0,
    }
    const index = indexPresence(presence([p("ada", "a")], [lock]), "me")
    expect(index.a).toMatchObject({ viewers: [], lock })
    // My own lock isn't shown to me.
    expect(indexPresence(presence([], [lock]), "ada")).toEqual({})
  })

  it("keeps unchanged entries' identity so their rows don't re-render", () => {
    const first = indexPresence(presence([p("ada", "a"), p("ben", "b")]), "me")
    const second = indexPresence(
      presence([p("ada", "a"), p("ben", "c")]),
      "me",
      first
    )
    expect(second.a).toBe(first.a)
    expect(second.b).toBeUndefined()
    expect(second.c!.viewers[0]!.id).toBe("ben")
  })

  it("is empty without presence", () => {
    expect(indexPresence(null, "me")).toEqual({})
  })
})
