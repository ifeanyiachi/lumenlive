import { describe, it, expect } from "vitest"
import type { Theme } from "@/types/theme"
import { BUILTIN_THEMES } from "./builtins"
import { buildThemeRegistry, findThemeById, themesForPicker } from "./registry"

const custom: Theme = {
  id: "custom-1",
  name: "Mine",
  type: "song",
  builtin: false,
  pinned: false,
  createdAt: 1,
  updatedAt: 1,
  resolution: { width: 1920, height: 1080 },
  background: { type: "solid", color: "#000" },
  elements: [],
}

describe("buildThemeRegistry", () => {
  it("returns built-ins first, then customs", () => {
    const reg = buildThemeRegistry([custom])
    expect(reg).toHaveLength(BUILTIN_THEMES.length + 1)
    expect(reg.slice(0, BUILTIN_THEMES.length)).toEqual(BUILTIN_THEMES)
    expect(reg[reg.length - 1]).toBe(custom)
  })

  it("returns just the built-ins with no customs", () => {
    expect(buildThemeRegistry([])).toEqual(BUILTIN_THEMES)
  })
})

describe("findThemeById", () => {
  it("finds built-ins and customs by id", () => {
    expect(findThemeById([custom], "builtin-song")?.type).toBe("song")
    expect(findThemeById([custom], "custom-1")).toBe(custom)
    expect(findThemeById([custom], "nope")).toBeUndefined()
  })
})

describe("themesForPicker", () => {
  const overlay = (id: string): Theme => ({ ...custom, id, type: "overlay" })
  const pool = [custom, overlay("o1"), overlay("o2"), overlay("o3")]

  it("keeps only the requested type, default first, others in order", () => {
    const { themes, defaultId } = themesForPicker(pool, "overlay", "o2")
    expect(themes.map((t) => t.id)).toEqual(["o2", "o1", "o3"])
    expect(defaultId).toBe("o2")
  })

  it("falls back to the first theme when the default is missing or null", () => {
    expect(themesForPicker(pool, "overlay", "gone").defaultId).toBe("o1")
    expect(themesForPicker(pool, "overlay", null).defaultId).toBe("o1")
  })

  it("has no default when there are no themes of the type", () => {
    expect(themesForPicker(pool, "countdown", null)).toEqual({
      themes: [],
      defaultId: undefined,
    })
  })
})
