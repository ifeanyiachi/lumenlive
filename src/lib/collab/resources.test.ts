import { describe, expect, it } from "vitest"

import type { ServiceSchedule } from "@/types/schedule"
import type { Presentation } from "@/types/slide"
import type { Song } from "@/types/song"
import type { Theme } from "@/types/theme"

import {
  gatherResources,
  missingResources,
  noResources,
  parseResources,
  referencedByOp,
  referencedIds,
  resourcesKey,
} from "./resources"

const song = (id: string) =>
  ({
    id,
    title: id,
    sections: [],
    arrangements: [{ id: "a", isDefault: true }],
  }) as unknown as Song

const presentation = (id: string): Presentation => ({
  id,
  name: id,
  slides: [],
  createdAt: 0,
  updatedAt: 1,
})

const theme = (id: string, builtin = false) =>
  ({
    id,
    name: id,
    type: "song",
    builtin,
    elements: [],
    resolution: { width: 1920, height: 1080 },
    background: { type: "color" },
  }) as unknown as Theme

const schedule: ServiceSchedule = {
  id: "s",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [
    {
      id: "1",
      type: "song",
      label: "x",
      order: 0,
      songId: "song-1",
      cachedTitle: "x",
      themeId: "theme-1",
    },
    {
      id: "2",
      type: "slide",
      label: "y",
      order: 1,
      presentationId: "pres-1",
      slideIndex: 0,
    },
  ],
}

describe("referenced resources", () => {
  it("collects what items refer to", () => {
    const ids = referencedIds(schedule)
    expect([...ids.songIds]).toEqual(["song-1"])
    expect([...ids.presentationIds]).toEqual(["pres-1"])
    expect([...ids.themeIds]).toEqual(["theme-1"])
    expect(noResources(referencedIds(null))).toBe(true)
  })

  it("collects what an op's item refers to", () => {
    expect([
      ...referencedByOp({
        type: "appendItem",
        scheduleId: "s",
        item: schedule.items[0]!,
        at: 0,
      }).songIds,
    ]).toEqual(["song-1"])
    expect(
      noResources(
        referencedByOp({
          type: "removeItems",
          scheduleId: "s",
          itemIds: ["1"],
          at: 0,
        })
      )
    ).toBe(true)
  })

  it("gathers them from the library, leaving built-in themes out", () => {
    const r = gatherResources(referencedIds(schedule), {
      songs: [song("song-1"), song("other")],
      presentations: [presentation("pres-1")],
      customThemes: [theme("theme-1"), theme("theme-2")],
    })
    expect(r.songs.map((s) => s.id)).toEqual(["song-1"])
    expect(r.presentations.map((p) => p.id)).toEqual(["pres-1"])
    expect(r.themes.map((t) => t.id)).toEqual(["theme-1"])
  })
})

describe("parseResources / missingResources", () => {
  it("keeps well-formed entries, marks themes as custom, drops the rest", () => {
    const parsed = parseResources({
      songs: [
        song("s1"),
        { id: "s2", title: "no arrangements", sections: [], arrangements: [] },
        "x",
      ],
      presentations: [presentation("p1"), { id: "p2" }],
      themes: [theme("t1", true), { id: "t2", name: "t" }],
    })
    expect(parsed.songs.map((s) => s.id)).toEqual(["s1"])
    expect(parsed.presentations.map((p) => p.id)).toEqual(["p1"])
    expect(parsed.themes.map((t) => [t.id, t.builtin])).toEqual([["t1", false]])
    expect(parseResources(null)).toEqual({
      songs: [],
      presentations: [],
      themes: [],
    })
  })

  it("only adds what's missing", () => {
    const incoming = {
      songs: [song("have"), song("new")],
      presentations: [presentation("p")],
      themes: [],
    }
    const missing = missingResources(incoming, {
      songIds: new Set(["have"]),
      presentationIds: new Set(["p"]),
      themeIds: new Set(),
    })
    expect(missing.songs.map((s) => s.id)).toEqual(["new"])
    expect(missing.presentations).toEqual([])
  })

  it("keys a resource set by ids and update times", () => {
    const a = {
      songs: [song("s")],
      presentations: [presentation("p")],
      themes: [],
    }
    expect(resourcesKey(a)).toBe(resourcesKey(structuredClone(a)))
    expect(resourcesKey(a)).not.toBe(
      resourcesKey({
        ...a,
        presentations: [{ ...presentation("p"), updatedAt: 9 }],
      })
    )
  })
})
