import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const store = {
  get: vi.fn(),
  set: vi.fn(),
  save: vi.fn(),
}

vi.mock("@tauri-apps/plugin-store", () => ({
  load: vi.fn(async () => store),
}))

/**
 * Hydration is memoized at module scope, so each test imports a fresh copy of
 * the store module.
 */
async function freshStore() {
  vi.resetModules()
  return import("./collab-store")
}

describe("collab store", () => {
  beforeEach(() => {
    store.get.mockReset()
    store.set.mockReset()
    store.save.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("saves the defaults on first run so the join code stays stable", async () => {
    store.get.mockResolvedValue(undefined)
    const { hydrateCollab, useCollabStore } = await freshStore()
    await hydrateCollab()

    const { policy } = useCollabStore.getState()
    expect(store.set).toHaveBeenCalledWith("policy", policy)
    expect(store.save).toHaveBeenCalled()
  })

  it("normalizes a persisted policy on hydrate", async () => {
    store.get.mockResolvedValue({
      sessionName: "Main Hall",
      joinCode: "987654",
      goLive: { media: "allowed", scripture: "nonsense" },
    })
    const { hydrateCollab, useCollabStore } = await freshStore()
    await hydrateCollab()

    const { policy } = useCollabStore.getState()
    expect(policy.sessionName).toBe("Main Hall")
    expect(policy.joinCode).toBe("987654")
    expect(policy.goLive.media).toBe("allowed")
    expect(policy.goLive.scripture).toBe("allowed")
    expect(store.set).not.toHaveBeenCalled()
  })

  it("debounces saves after hydration", async () => {
    store.get.mockResolvedValue({ joinCode: "987654" })
    const { hydrateCollab, useCollabStore } = await freshStore()
    await hydrateCollab()
    vi.useFakeTimers()

    const s = useCollabStore.getState()
    s.updateSession({ sessionName: "A" })
    s.updateSession({ sessionName: "AB" })
    s.setGoLiveRule("song", "allowed")
    expect(store.set).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    expect(store.set).toHaveBeenCalledTimes(1)
    expect(store.set).toHaveBeenCalledWith(
      "policy",
      expect.objectContaining({
        sessionName: "AB",
        goLive: expect.objectContaining({ song: "allowed" }),
      })
    )
  })

  it("skips the write when an edit changes nothing", async () => {
    const { useCollabStore } = await freshStore()
    const before = useCollabStore.getState().policy
    useCollabStore
      .getState()
      .setGoLiveRule("scripture", before.goLive.scripture)
    useCollabStore.getState().setDeviceRole("missing", "viewer")
    expect(useCollabStore.getState().policy).toBe(before)
  })

  it("clamps the approval timeout", async () => {
    const { useCollabStore } = await freshStore()
    useCollabStore.getState().setApprovalTimeout({ seconds: 1 })
    expect(useCollabStore.getState().policy.approvalTimeout.seconds).toBe(5)
    useCollabStore.getState().setApprovalTimeout({ onTimeout: "approve" })
    expect(useCollabStore.getState().policy.approvalTimeout).toEqual({
      seconds: 5,
      onTimeout: "approve",
    })
  })

  it("regenerates a valid, different join code", async () => {
    const { useCollabStore } = await freshStore()
    const { isValidJoinCode } = await import("@/lib/collab")
    const codes = new Set<string>()
    for (let i = 0; i < 5; i++) {
      useCollabStore.getState().regenerateJoinCode()
      const code = useCollabStore.getState().policy.joinCode
      expect(isValidJoinCode(code)).toBe(true)
      codes.add(code)
    }
    // Five random six-digit codes colliding into one is vanishingly unlikely.
    expect(codes.size).toBeGreaterThan(1)
  })
})
