import { describe, expect, it } from "vitest"

import type { BroadcastOutput } from "@/types/broadcast"

import { audienceOutputsToTurnOff, isAudienceOutput } from "./audience-outputs"

type Output = Pick<
  BroadcastOutput,
  "id" | "name" | "mode" | "outputType" | "enabled"
>

const output = (overrides: Partial<Output> & { id: string }): Output => ({
  name: overrides.id,
  mode: "normal",
  outputType: "display",
  enabled: false,
  ...overrides,
})

describe("isAudienceOutput", () => {
  it("counts main displays and every NDI feed, not stage displays", () => {
    expect(isAudienceOutput({ mode: "normal", outputType: "display" })).toBe(
      true
    )
    expect(isAudienceOutput({ mode: "normal" })).toBe(true)
    expect(isAudienceOutput({ mode: "stage", outputType: "ndi" })).toBe(true)
    expect(isAudienceOutput({ mode: "stage", outputType: "display" })).toBe(
      false
    )
  })
})

describe("audienceOutputsToTurnOff", () => {
  it("returns nothing when no audience output is on", () => {
    const outputs = [
      output({ id: "main" }),
      output({ id: "stage", mode: "stage", enabled: true }),
    ]
    expect(audienceOutputsToTurnOff(outputs, new Set(["stage"]))).toEqual([])
  })

  it("marks open windows as showing", () => {
    const outputs = [output({ id: "main", name: "Program", enabled: true })]
    expect(audienceOutputsToTurnOff(outputs, new Set(["main"]))).toEqual([
      { id: "main", name: "Program", showing: true },
    ])
  })

  it("includes outputs saved as enabled with no window, but not as showing", () => {
    // The default Program output, or one waiting for its display.
    const outputs = [output({ id: "main", name: "Program", enabled: true })]
    expect(audienceOutputsToTurnOff(outputs, new Set())).toEqual([
      { id: "main", name: "Program", showing: false },
    ])
  })

  it("includes an open window even when it's saved as off", () => {
    const outputs = [output({ id: "alt", name: "Alt", enabled: false })]
    expect(audienceOutputsToTurnOff(outputs, new Set(["alt"]))).toEqual([
      { id: "alt", name: "Alt", showing: true },
    ])
  })

  it("leaves stage displays alone but switches off a stage NDI feed", () => {
    const outputs = [
      output({ id: "stage", mode: "stage", enabled: true }),
      output({ id: "ndi", mode: "stage", outputType: "ndi", enabled: true }),
    ]
    expect(
      audienceOutputsToTurnOff(outputs, new Set(["stage", "ndi"])).map(
        (o) => o.id
      )
    ).toEqual(["ndi"])
  })
})
