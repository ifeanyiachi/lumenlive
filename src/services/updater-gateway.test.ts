import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const invoke = vi.fn()

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}))
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }))
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn() }))

type Gateway = typeof import("./updater-gateway")
let UPDATE_MANIFEST_URLS: Gateway["UPDATE_MANIFEST_URLS"]
let fetchUpdatePolicy: Gateway["fetchUpdatePolicy"]

// The endpoint list is fixed at module load, so clear any developer .env
// override first and import afterwards to exercise the built-in defaults.
beforeAll(async () => {
  vi.stubEnv("VITE_UPDATE_MANIFEST_URL", "")
  ;({ UPDATE_MANIFEST_URLS, fetchUpdatePolicy } =
    await import("./updater-gateway"))
  vi.unstubAllEnvs()
})

const R2 = "https://downloads.lumenlive.xyz/desktop/latest.json"
const GITHUB =
  "https://github.com/ifeanyiachi/lumenlive/releases/latest/download/latest.json"

/** The URL passed to each `licensing_request` call, in call order. */
function requestedUrls(): string[] {
  return invoke.mock.calls.map(
    (call) => (call[1] as { req: { url: string } }).req.url
  )
}

describe("updater gateway policy endpoints", () => {
  beforeEach(() => {
    invoke.mockReset()
  })

  it("prefers the R2 manifest and keeps GitHub as the fallback", () => {
    expect(UPDATE_MANIFEST_URLS).toEqual([R2, GITHUB])
  })

  it("reads the policy from R2 without touching GitHub when R2 answers", async () => {
    invoke.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ minimumSupportedVersion: "0.7.0" }),
    })

    await expect(fetchUpdatePolicy()).resolves.toEqual({
      minimumSupportedVersion: "0.7.0",
    })
    expect(requestedUrls()).toEqual([R2])
  })

  it("falls back to GitHub when R2 errors or returns a non-2xx status", async () => {
    invoke.mockResolvedValueOnce({ status: 404, body: "" })
    invoke.mockResolvedValueOnce({ status: 200, body: "{}" })

    await expect(fetchUpdatePolicy()).resolves.toEqual({
      minimumSupportedVersion: null,
    })
    expect(requestedUrls()).toEqual([R2, GITHUB])

    invoke.mockReset()
    invoke.mockRejectedValueOnce(new Error("dns failure"))
    invoke.mockResolvedValueOnce({ status: 200, body: "{}" })
    await expect(fetchUpdatePolicy()).resolves.toEqual({
      minimumSupportedVersion: null,
    })
    expect(requestedUrls()).toEqual([R2, GITHUB])
  })

  it("throws the last failure when every endpoint fails", async () => {
    invoke.mockRejectedValueOnce(new Error("r2 down"))
    invoke.mockResolvedValueOnce({ status: 503, body: "" })

    await expect(fetchUpdatePolicy()).rejects.toThrow("HTTP 503")
  })
})
