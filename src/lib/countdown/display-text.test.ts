import { describe, it, expect } from "vitest"
import { DEFAULT_COUNTDOWN, type CountdownTimer } from "@/types/alert"
import { countdownDisplayText, withDisplayText } from "./display-text"

const timer = (patch: Partial<CountdownTimer>): CountdownTimer => ({
  ...DEFAULT_COUNTDOWN,
  ...patch,
})

describe("countdownDisplayText", () => {
  it("returns the on-screen text, never the name", () => {
    expect(
      countdownDisplayText(
        timer({ label: "Pre-service", displayText: "Starting in" })
      )
    ).toBe("Starting in")
    expect(
      countdownDisplayText(timer({ label: "Pre-service", displayText: "" }))
    ).toBeUndefined()
  })

  it("is undefined when switched off", () => {
    expect(
      countdownDisplayText(
        timer({ displayText: "Starting in", showLabel: false })
      )
    ).toBeUndefined()
  })

  it("trims and treats whitespace as blank", () => {
    expect(countdownDisplayText(timer({ displayText: "  Hi  " }))).toBe("Hi")
    expect(countdownDisplayText(timer({ displayText: "   " }))).toBeUndefined()
  })
})

describe("withDisplayText", () => {
  it("copies the name into the text for timers saved before the field", () => {
    const old = timer({ label: "Doors open" })
    delete old.displayText
    expect(withDisplayText(old).displayText).toBe("Doors open")
  })

  it("leaves timers that already have the field alone, even blank", () => {
    const t = timer({ label: "Doors open", displayText: "" })
    expect(withDisplayText(t)).toBe(t)
  })
})
