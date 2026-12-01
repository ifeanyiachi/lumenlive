import { describe, it, expect } from "vitest"
import {
  ALERT_LAYOUTS,
  alertLayoutOf,
  alertLayoutPatch,
  readableTextColor,
  alertDurationOptions,
  alertCountdown,
  formatTimeLeft,
} from "./template-editing"

describe("alert layouts", () => {
  it("round-trips every layout through its style/position patch", () => {
    for (const layout of ALERT_LAYOUTS) {
      expect(alertLayoutOf(alertLayoutPatch(layout))).toBe(layout)
    }
  })

  it("reads banners by position", () => {
    expect(alertLayoutOf({ style: "banner", position: "top" })).toBe(
      "top-banner"
    )
    expect(alertLayoutOf({ style: "banner", position: "bottom" })).toBe(
      "bottom-banner"
    )
  })

  it("ignores position for lower thirds and fullscreen", () => {
    expect(alertLayoutOf({ style: "lower-third", position: "top" })).toBe(
      "lower-third"
    )
    expect(alertLayoutOf({ style: "fullscreen", position: "top" })).toBe(
      "fullscreen"
    )
  })
})

describe("readableTextColor", () => {
  it("puts white text on dark backgrounds", () => {
    expect(readableTextColor("#dc2626")).toBe("#ffffff")
    expect(readableTextColor("#2563eb")).toBe("#ffffff")
    expect(readableTextColor("#000000")).toBe("#ffffff")
  })

  it("puts black text on light backgrounds", () => {
    expect(readableTextColor("#facc15")).toBe("#000000")
    expect(readableTextColor("#ffffff")).toBe("#000000")
  })
})

describe("alertDurationOptions", () => {
  it("lists the presets with 'until taken down' last", () => {
    expect(alertDurationOptions(10000)).toEqual([
      5000, 10000, 15000, 20000, 30000, 0,
    ])
  })

  it("keeps a custom duration in order", () => {
    expect(alertDurationOptions(12000)).toEqual([
      5000, 10000, 12000, 15000, 20000, 30000, 0,
    ])
  })

  it("does not duplicate 0", () => {
    expect(alertDurationOptions(0).filter((d) => d === 0)).toHaveLength(1)
  })
})

describe("alertCountdown", () => {
  it("is null for alerts without a timer", () => {
    expect(alertCountdown({ startedAt: 0, duration: 0 }, 5000)).toBeNull()
  })

  it("reports time left and the remaining fraction", () => {
    expect(alertCountdown({ startedAt: 1000, duration: 10000 }, 5000)).toEqual({
      remainingMs: 6000,
      fraction: 0.6,
    })
  })

  it("never goes negative", () => {
    expect(alertCountdown({ startedAt: 0, duration: 1000 }, 9000)).toEqual({
      remainingMs: 0,
      fraction: 0,
    })
  })
})

describe("formatTimeLeft", () => {
  it("formats m:ss, rounding up", () => {
    expect(formatTimeLeft(6000)).toBe("0:06")
    expect(formatTimeLeft(5200)).toBe("0:06")
    expect(formatTimeLeft(0)).toBe("0:00")
    expect(formatTimeLeft(75000)).toBe("1:15")
  })
})
