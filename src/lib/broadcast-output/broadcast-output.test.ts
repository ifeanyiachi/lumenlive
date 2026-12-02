import { describe, expect, it } from "vitest"
import {
  formatCountdownTime,
  drawAlertOverlay,
  alertBarLayout,
  drawCountdownOverlay,
  drawPropsOverlay,
  drawTransitionFrame,
} from "./overlays"
import { toFitConfig, shouldPushNdiFrame } from "./frame"
import { DEFAULT_MEDIA_FIT } from "@/lib/media-fit"
import type {
  ActiveAlert,
  AlertTemplate,
  ActiveCountdown,
  CountdownTimer,
} from "@/types/alert"
import type { BroadcastProp } from "@/types/broadcast"
import type { Theme } from "@/types/theme"
import { COUNTDOWN_BUILTIN, OVERLAY_BUILTIN } from "@/lib/theme/builtins"

/** Recording 2D context: records method names + fillText strings; measureText
 *  returns a length-proportional width. */
function recordingCtx() {
  const calls: string[] = []
  const texts: string[] = []
  const handler: ProxyHandler<Record<string, unknown>> = {
    get(_t, prop: string) {
      if (prop === "measureText")
        return (t: string) => ({ width: t.length * 10 })
      if (prop === "fillText")
        return (t: string) => {
          calls.push("fillText")
          texts.push(t)
        }
      if (prop === "canvas") return { width: 1920, height: 1080 }
      return (...args: unknown[]) => {
        void args
        calls.push(prop)
      }
    },
    set() {
      return true
    },
  }
  return {
    ctx: new Proxy({}, handler) as unknown as CanvasRenderingContext2D,
    calls,
    texts,
  }
}

describe("formatCountdownTime", () => {
  it("defaults to mm:ss, clamping negatives to 0:00", () => {
    expect(formatCountdownTime(65, "mm:ss")).toBe("01:05")
    expect(formatCountdownTime(-3, "mm:ss")).toBe("00:00")
  })
  it("supports minutes and hh:mm:ss", () => {
    expect(formatCountdownTime(90, "minutes")).toBe("2") // ceil(90/60)
    expect(formatCountdownTime(3661, "hh:mm:ss")).toBe("01:01:01")
  })
})

describe("overlay painters", () => {
  it("drawAlertOverlay no-ops on empty and paints the message otherwise", () => {
    const empty = recordingCtx()
    drawAlertOverlay(empty.ctx, 1920, 1080, [])
    expect(empty.calls).toHaveLength(0)

    const alert = { id: "a", message: "Fire drill" } as ActiveAlert
    const template = {
      style: "bar",
      position: "bottom",
      backgroundColor: "#000",
      textColor: "#fff",
      fontSize: 40,
    } as unknown as AlertTemplate
    const r = recordingCtx()
    drawAlertOverlay(r.ctx, 1920, 1080, [{ alert, template }])
    expect(r.calls).toContain("fillRect")
    expect(r.texts).toContain("Fire drill")
  })

  it("drawAlertOverlay paints a themed alert through its overlay theme", () => {
    const alert = { id: "themed", message: "Parents of #42" } as ActiveAlert
    const template = {
      name: "Nursery Call",
      style: "lower-third",
      position: "bottom",
      backgroundColor: "#dc2626",
      textColor: "#fff",
      fontSize: 40,
    } as unknown as AlertTemplate
    const custom = recordingCtx()
    drawAlertOverlay(custom.ctx, 1920, 1080, [{ alert, template }])
    const themed = recordingCtx()
    drawAlertOverlay(themed.ctx, 1920, 1080, [
      { alert, template, theme: OVERLAY_BUILTIN },
    ])
    // The custom bar is a full-width fillRect; the theme draws its own shapes.
    expect(custom.calls).toContain("fillRect")
    expect(themed.calls).not.toContain("fillRect")
    expect(themed.texts.join(" ")).toContain("Parents of #42")
    expect(themed.texts.join(" ")).toContain("Nursery Call")
  })

  it("themed alerts and countdowns draw their images from the passed cache", () => {
    const LOGO = "asset://logo.png"
    const withLogo = (base: Theme): Theme => ({
      ...base,
      elements: [
        ...base.elements,
        {
          id: "logo",
          type: "image",
          imageUrl: LOGO,
          objectFit: "contain",
          opacity: 1,
          borderRadius: 0,
          x: 80,
          y: 5,
          width: 15,
          height: 15,
        } as Theme["elements"][number],
      ],
    })
    const overlay = withLogo(OVERLAY_BUILTIN)
    // Solid ground: the recording context can't build the built-in's gradient.
    const cdTheme: Theme = {
      ...withLogo(COUNTDOWN_BUILTIN),
      background: { type: "solid", color: "#000000" },
    }
    const cache = new Map([[LOGO, {} as HTMLImageElement]])
    const alert = { id: "img-alert", message: "Hi" } as ActiveAlert
    const template = { name: "T" } as AlertTemplate
    const countdown = {
      id: "img-cd",
      timerId: "t",
      mode: "duration",
      startedAt: 0,
      durationSeconds: 60,
      state: "running",
    } as unknown as ActiveCountdown
    const timer = {
      id: "t",
      format: "mm:ss",
      endAction: "none",
    } as unknown as CountdownTimer

    const drawn = (paint: (ctx: CanvasRenderingContext2D) => void) => {
      const r = recordingCtx()
      paint(r.ctx)
      return r.calls.includes("drawImage")
    }
    expect(
      drawn((ctx) =>
        drawAlertOverlay(ctx, 1920, 1080, [{ alert, template, theme: overlay }])
      )
    ).toBe(false)
    expect(
      drawn((ctx) =>
        drawAlertOverlay(
          ctx,
          1920,
          1080,
          [{ alert, template, theme: overlay }],
          cache
        )
      )
    ).toBe(true)
    expect(
      drawn((ctx) =>
        drawCountdownOverlay(
          ctx,
          1920,
          1080,
          [{ countdown, timer, theme: cdTheme }],
          1000,
          cache
        )
      )
    ).toBe(true)
  })

  it("drawAlertOverlay bar geometry stays byte-identical to the inline formula", () => {
    // Records every fillRect(x, y, w, h) so we can assert the exact bar rect.
    function rectRecordingCtx() {
      const rects: number[][] = []
      const handler: ProxyHandler<Record<string, unknown>> = {
        get(_t, prop: string) {
          if (prop === "measureText")
            return (t: string) => ({ width: t.length * 10 })
          if (prop === "fillRect")
            return (x: number, y: number, w: number, h: number) =>
              rects.push([x, y, w, h])
          if (prop === "canvas") return { width: 1920, height: 1080 }
          return () => {}
        },
        set() {
          return true
        },
      }
      return {
        ctx: new Proxy({}, handler) as unknown as CanvasRenderingContext2D,
        rects,
      }
    }

    // The original inline geometry, kept here as the reference implementation.
    function referenceRect(style: string, position: string, h: number) {
      const isFullscreen = style === "fullscreen"
      const isLowerThird = style === "lower-third"
      const isTop = position === "top"
      let barH: number
      let barY: number
      if (isFullscreen) {
        barH = h
        barY = 0
      } else if (isLowerThird) {
        barH = Math.round(h / 3)
        barY = isTop ? 0 : h - barH
      } else {
        barH = Math.round(h * 0.08)
        barY = isTop ? 0 : h - barH
      }
      return { barY, barH }
    }

    for (const style of ["banner", "lower-third", "fullscreen"] as const) {
      for (const position of ["top", "bottom"] as const) {
        for (const [w, h] of [
          [1920, 1080],
          [3840, 2160],
          [1280, 720],
          [1366, 768],
        ]) {
          const template = {
            style,
            position,
            backgroundColor: "#000",
            textColor: "#fff",
            fontSize: 40,
          } as unknown as AlertTemplate
          const alert = { id: "a", message: "x" } as ActiveAlert
          const r = rectRecordingCtx()
          drawAlertOverlay(r.ctx, w, h, [{ alert, template }])
          const { barY, barH } = referenceRect(style, position, h)
          expect(r.rects[0]).toEqual([0, barY, w, barH])
        }
      }
    }
  })

  it("alertBarLayout reports the bar's proportions and anchor", () => {
    const mk = (style: string, position: string) =>
      alertBarLayout({ style, position } as unknown as AlertTemplate)
    expect(mk("fullscreen", "bottom")).toEqual({
      heightFrac: 1,
      top: false,
      fullscreen: true,
    })
    expect(mk("lower-third", "bottom")).toEqual({
      heightFrac: 1 / 3,
      top: false,
      fullscreen: false,
    })
    expect(mk("banner", "top")).toEqual({
      heightFrac: 0.08,
      top: true,
      fullscreen: false,
    })
  })

  it("drawCountdownOverlay is deterministic in the injected `now`", () => {
    const countdown = {
      id: "c",
      timerId: "t",
      mode: "duration",
      startedAt: 1000,
      durationSeconds: 60,
      state: "running",
      accumulatedPausedMs: 0,
    } as ActiveCountdown
    const timer = {
      format: "mm:ss",
      position: "center",
      fontSize: 100,
      fontFamily: "Inter",
      backgroundColor: "#000",
      textColor: "#fff",
      showLabel: false,
    } as CountdownTimer
    // now is 10s after start → 50s remaining → "00:50".
    const r = recordingCtx()
    drawCountdownOverlay(r.ctx, 1920, 1080, [{ countdown, timer }], 11000)
    expect(r.texts).toContain("00:50")
  })

  it("drawCountdownOverlay draws a progress ring in fullscreen mode", () => {
    const countdown = {
      id: "c",
      timerId: "t",
      mode: "duration",
      startedAt: 1000,
      durationSeconds: 60,
      state: "running",
      accumulatedPausedMs: 0,
    } as ActiveCountdown
    const timer = {
      format: "mm:ss",
      position: "fullscreen",
      fontSize: 100,
      fontFamily: "Inter",
      backgroundColor: "#000",
      textColor: "#fff",
      showLabel: true,
      label: "Pre-service",
      displayText: "Starting Soon",
      endAction: "flash",
    } as CountdownTimer
    const r = recordingCtx()
    drawCountdownOverlay(r.ctx, 1920, 1080, [{ countdown, timer }], 11000)
    // Fullscreen scrims the frame, strokes the ring arc, and prints the time.
    expect(r.calls).toContain("fillRect")
    expect(r.calls).toContain("arc")
    expect(r.calls).toContain("stroke")
    expect(r.texts).toContain("00:50")
    expect(r.texts).toContain("Starting Soon")
    // The timer's name is private to the operator.
    expect(r.texts).not.toContain("Pre-service")
  })

  it("drawCountdownOverlay renders through a countdown theme when supplied", () => {
    const countdown = {
      id: "c",
      timerId: "t",
      mode: "duration",
      startedAt: 1000,
      durationSeconds: 60,
      state: "running",
      accumulatedPausedMs: 0,
    } as ActiveCountdown
    const timer = {
      format: "mm:ss",
      position: "center",
      fontSize: 100,
      fontFamily: "Inter",
      backgroundColor: "#000",
      textColor: "#fff",
      showLabel: true,
      label: "Pre-service",
      displayText: "STARTING SOON",
      endAction: "flash",
      styleMode: "theme",
    } as CountdownTimer
    // Solid-background countdown Theme: this Proxy ctx can't build a real
    // gradient, so a solid bg keeps the slide-render pass painting. A heading +
    // timer placeholder (flip F3) — the runtime label overrides the heading.
    const theme: Theme = {
      id: "cd",
      name: "cd",
      type: "countdown",
      builtin: false,
      pinned: false,
      createdAt: 0,
      updatedAt: 0,
      resolution: { width: 1920, height: 1080 },
      background: { type: "solid", color: "#000" },
      elements: [
        {
          id: "h",
          type: "text",
          x: 10,
          y: 20,
          width: 80,
          height: 12,
          text: "Service starts in",
          fontFamily: "Inter",
          fontSize: 40,
          fontWeight: 600,
          bold: false,
          italic: false,
          underline: false,
          color: "#fff",
          horizontalAlign: "center",
          verticalAlign: "middle",
          lineHeight: 1.2,
          textTransform: "none",
        },
        {
          id: "tm",
          type: "timer",
          x: 10,
          y: 40,
          width: 80,
          height: 26,
          mode: "duration",
          durationSeconds: 600,
          format: "mm:ss",
          fontFamily: "Inter",
          fontSize: 140,
          fontWeight: 800,
          italic: false,
          color: "#fff",
          horizontalAlign: "center",
          verticalAlign: "middle",
        },
      ],
    }
    const r = recordingCtx()
    drawCountdownOverlay(
      r.ctx,
      1920,
      1080,
      [{ countdown, timer, theme }],
      11000
    )
    // Themed path paints the digits and label via the slide renderer.
    expect(r.texts).toContain("00:50")
    expect(r.texts.some((t) => t.includes("STARTING SOON"))).toBe(true)
  })

  it("themed alert/countdown animated backgrounds advance with frameTime", () => {
    // Records every call with its args, and hands out gradient stubs so the
    // animated-background pass can paint through this fake context.
    const argCtx = () => {
      const ops: string[] = []
      const gradient = { addColorStop() {} }
      const handler: ProxyHandler<Record<string, unknown>> = {
        get(_t, prop: string) {
          if (
            prop === "createLinearGradient" ||
            prop === "createRadialGradient"
          )
            return (...args: unknown[]) => {
              ops.push(`${prop}${JSON.stringify(args)}`)
              return gradient
            }
          if (prop === "measureText")
            return (t: string) => ({ width: t.length * 10 })
          if (prop === "canvas") return { width: 1920, height: 1080 }
          return (...args: unknown[]) => {
            ops.push(`${prop}${JSON.stringify(args)}`)
          }
        },
        set() {
          return true
        },
      }
      return {
        ctx: new Proxy({}, handler) as unknown as CanvasRenderingContext2D,
        ops,
      }
    }
    const animated: Theme = {
      ...OVERLAY_BUILTIN,
      background: {
        type: "animated",
        animated: {
          preset: "aurora",
          palette: ["#7c3aed", "#2563eb", "#0ea5e9"],
          speed: 1,
          intensity: 0.7,
        },
      },
      elements: [],
    }
    const alert = {
      id: "a",
      templateId: "tpl",
      message: "hi",
    } as unknown as ActiveAlert
    const template = { id: "tpl", style: "bar" } as unknown as AlertTemplate
    const countdown = {
      id: "c",
      timerId: "t",
      mode: "duration",
      startedAt: 0,
      durationSeconds: 60,
      state: "running",
    } as unknown as ActiveCountdown
    const timer = {
      id: "t",
      format: "mm:ss",
      endAction: "none",
    } as unknown as CountdownTimer

    const alertOps = (frameTime?: number) => {
      const r = argCtx()
      drawAlertOverlay(
        r.ctx,
        1920,
        1080,
        [{ alert, template, theme: animated }],
        undefined,
        undefined,
        frameTime
      )
      return r.ops.join("|")
    }
    const countdownOps = (frameTime?: number) => {
      const r = argCtx()
      drawCountdownOverlay(
        r.ctx,
        1920,
        1080,
        [{ countdown, timer, theme: { ...animated, type: "countdown" } }],
        1000,
        undefined,
        undefined,
        frameTime
      )
      return r.ops.join("|")
    }

    // Omitting the clock is the old frozen-at-t=0 frame, byte for byte.
    expect(alertOps(undefined)).toBe(alertOps(0))
    expect(countdownOps(undefined)).toBe(countdownOps(0))
    // With a clock the background moves between frames.
    expect(alertOps(4000)).not.toBe(alertOps(0))
    expect(countdownOps(4000)).not.toBe(countdownOps(0))
  })

  it("drawPropsOverlay paints text props and no-ops on empty", () => {
    const empty = recordingCtx()
    drawPropsOverlay(empty.ctx, 1920, 1080, [], new Map())
    expect(empty.calls).toHaveLength(0)

    const prop = {
      id: "p",
      type: "text",
      x: 0,
      y: 0,
      width: 50,
      height: 20,
      text: "Hi",
    } as BroadcastProp
    const r = recordingCtx()
    drawPropsOverlay(r.ctx, 1920, 1080, [prop], new Map())
    expect(r.texts).toContain("Hi")
  })

  it("drawPropsOverlay clips and scrolls a marquee, advancing with `now`", () => {
    const marquee = {
      id: "m",
      type: "marquee",
      x: 0,
      y: 90,
      width: 100,
      height: 8,
      text: "Scroll me",
      fontSize: 32,
      scrollSpeed: 120,
      scrollDirection: "left",
    } as BroadcastProp

    // Records the x of every fillText so we can prove the offset moves.
    function xRecordingCtx() {
      const xs: number[] = []
      const handler: ProxyHandler<Record<string, unknown>> = {
        get(_t, prop: string) {
          if (prop === "measureText")
            return (t: string) => ({ width: t.length * 10 })
          if (prop === "fillText") return (_t: string, x: number) => xs.push(x)
          if (prop === "canvas") return { width: 1920, height: 1080 }
          return () => {}
        },
        set() {
          return true
        },
      }
      return {
        ctx: new Proxy({}, handler) as unknown as CanvasRenderingContext2D,
        xs,
      }
    }

    const a = xRecordingCtx()
    drawPropsOverlay(a.ctx, 1920, 1080, [marquee], new Map(), 0)
    expect(a.xs.length).toBeGreaterThan(0)

    // A small time step (< one period) shifts every copy left for "left" dir.
    const b = xRecordingCtx()
    drawPropsOverlay(b.ctx, 1920, 1080, [marquee], new Map(), 100)
    expect(b.xs[0]).toBeLessThan(a.xs[0])

    // Empty marquee text draws nothing.
    const empty = recordingCtx()
    drawPropsOverlay(
      empty.ctx,
      1920,
      1080,
      [{ ...marquee, text: "" }],
      new Map(),
      0
    )
    expect(empty.texts).toHaveLength(0)
  })

  it("drawTransitionFrame no-ops without a snapshot, draws it with one", () => {
    const noPrev = recordingCtx()
    drawTransitionFrame(noPrev.ctx, 1920, 1080, 0.5, "fade", null)
    expect(noPrev.calls).toHaveLength(0)

    const prev = {} as HTMLCanvasElement
    const r = recordingCtx()
    drawTransitionFrame(r.ctx, 1920, 1080, 0.5, "fade", prev)
    expect(r.calls).toContain("drawImage")
  })
})

describe("frame helpers", () => {
  it("toFitConfig fills defaults and passes through provided fields", () => {
    expect(toFitConfig({})).toEqual(DEFAULT_MEDIA_FIT)
    const custom = toFitConfig({ zoom: 2, containBackgroundColor: "#123456" })
    expect(custom.zoom).toBe(2)
    expect(custom.backgroundColor).toBe("#123456")
    expect(custom.fit).toBe(DEFAULT_MEDIA_FIT.fit)
  })

  it("shouldPushNdiFrame gates by fps interval unless forced", () => {
    // force always pushes regardless of timing.
    expect(shouldPushNdiFrame(1000, 1000, 24, true)).toBe(true)
    // 24fps → ~41.6ms interval (minus 2ms slack). 10ms since last push → skip.
    expect(shouldPushNdiFrame(1010, 1000, 24, false)).toBe(false)
    // 50ms since last push → allowed.
    expect(shouldPushNdiFrame(1050, 1000, 24, false)).toBe(true)
    // fps 0 falls back to 24.
    expect(shouldPushNdiFrame(1050, 1000, 0, false)).toBe(true)
  })
})
