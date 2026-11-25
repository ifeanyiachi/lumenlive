import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: vi.fn(() => Promise.resolve()),
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => {})),
}))

type Handler<T> = (payload: T) => void
const handlers: {
  joinRequest?: Handler<unknown>
  peerLeft?: Handler<unknown>
  peerAction?: Handler<unknown>
  client?: Handler<unknown>
} = {}

vi.mock("@/services/collab-gateway", () => ({
  startHosting: vi.fn(async () => ({
    port: 47613,
    hostId: "host-1",
    fingerprint: "ab".repeat(32),
    connectCodes: [],
    discoverable: true,
    discoveryError: null,
  })),
  stopHosting: vi.fn(async () => {}),
  updateHosting: vi.fn(async () => null),
  resolveJoin: vi.fn(async () => true),
  publishSnapshot: vi.fn(async () => {}),
  publishLive: vi.fn(async () => {}),
  kickPeer: vi.fn(async () => true),
  sendAdminState: vi.fn(async () => true),
  sendAdminAction: vi.fn(async () => {}),
  setPeerRole: vi.fn(async () => true),
  listPeers: vi.fn(async () => []),
  startDiscovery: vi.fn(async () => {}),
  stopDiscovery: vi.fn(async () => {}),
  join: vi.fn(async () => {}),
  leave: vi.fn(async () => {}),
  onJoinRequest: vi.fn(async (h: Handler<unknown>) => {
    handlers.joinRequest = h
    return () => delete handlers.joinRequest
  }),
  onPeerLeft: vi.fn(async (h: Handler<unknown>) => {
    handlers.peerLeft = h
    return () => delete handlers.peerLeft
  }),
  onPeerAction: vi.fn(async (h: Handler<unknown>) => {
    handlers.peerAction = h
    return () => delete handlers.peerAction
  }),
  onDiscoveredHosts: vi.fn(async () => () => {}),
  onClientEvent: vi.fn(async (h: Handler<unknown>) => {
    handlers.client = h
    return () => delete handlers.client
  }),
  subscribeAll: vi.fn(async (subs: (() => Promise<() => void>)[]) => {
    const disposers = await Promise.all(subs.map((s) => s()))
    return () => disposers.forEach((d) => d())
  }),
}))

import * as gateway from "@/services/collab-gateway"
import { checkOutputGate } from "@/services/output-gate"
import { createDefaultPolicy } from "@/lib/collab"
import type { JoinRequestEvent } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import { useBroadcastStore } from "./broadcast-store"
import { useCollabSessionStore } from "./collab-session-store"
import { useCollabStore } from "./collab-store"
import { useEntitlementsStore } from "./entitlements-store"
import { useScheduleStore } from "./schedule-store"

const g = vi.mocked(gateway)

function paidLicence(features: string[] = ["collaboration"]) {
  useEntitlementsStore.setState({
    licenseToken: "token",
    entitlement: {
      tier: "pro",
      features,
      limits: {
        maxDevices: -1,
        maxTranslations: -1,
        maxTranscriptionMinutes: -1,
      },
      trialEnd: null,
    },
  })
}

function request(overrides: Partial<JoinRequestEvent> = {}): JoinRequestEvent {
  return {
    connId: "c1",
    deviceId: "dev-1",
    deviceName: "Laptop",
    userName: "Ada",
    remoteIp: "192.168.1.9",
    licence: {
      valid: true,
      reason: "ok",
      tier: "pro",
      features: ["collaboration"],
      teamOrgId: null,
    },
    ...overrides,
  }
}

const sunday: ServiceSchedule = {
  id: "sunday",
  name: "Sunday",
  createdAt: 0,
  updatedAt: 0,
  items: [
    { id: "a", type: "header", label: "A", order: 0 },
    { id: "b", type: "header", label: "B", order: 1 },
  ],
}

const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(async () => {
  vi.clearAllMocks()
  const session = useCollabSessionStore.getState()
  if (session.host) await session.stopHosting()
  if (session.client && session.client.status !== "ended") await session.leave()
  useCollabSessionStore.setState({ host: null, client: null, error: null })
  useCollabStore.setState({ policy: createDefaultPolicy("123456") })
  useScheduleStore.setState({
    schedules: [],
    activeScheduleId: null,
    activeItemIndex: null,
    activeSlideIndex: null,
  })
  useBroadcastStore.setState({ outputs: [] })
  paidLicence()
})

describe("hosting", () => {
  it("needs a licence with collaboration", async () => {
    useEntitlementsStore.setState({ licenseToken: null })
    await useCollabSessionStore.getState().startHosting()
    expect(g.startHosting).not.toHaveBeenCalled()
    expect(useCollabSessionStore.getState().error).toMatch(/licence/)
  })

  it("starts with the policy's code and publishes the active schedule", async () => {
    useScheduleStore.setState({
      schedules: [{ ...sunday, excludedDeviceIds: ["x"] }],
      activeScheduleId: "sunday",
      activeItemIndex: 1,
    })
    await useCollabSessionStore.getState().startHosting()
    expect(g.startHosting).toHaveBeenCalledWith(
      expect.objectContaining({ joinCode: "123456" })
    )
    const snapshot = g.publishSnapshot.mock.calls[0]![0]
    expect(snapshot.schedule?.id).toBe("sunday")
    expect(snapshot.schedule).not.toHaveProperty("excludedDeviceIds")
    expect(g.publishLive).toHaveBeenCalledWith({
      scheduleId: "sunday",
      itemId: "b",
      slideIndex: null,
    })
  })

  it("holds a new device for approval, then accepts it as known", async () => {
    await useCollabSessionStore.getState().startHosting()
    handlers.joinRequest!(request())
    await flush()
    expect(g.resolveJoin).toHaveBeenCalledWith("c1", { kind: "pending" })
    expect(useCollabStore.getState().policy.devices).toEqual([])
    expect(useCollabSessionStore.getState().host!.approvals).toHaveLength(1)

    await useCollabSessionStore.getState().approveJoin("c1")
    expect(g.resolveJoin).toHaveBeenLastCalledWith("c1", {
      kind: "accept",
      role: "operator",
    })
    expect(useCollabStore.getState().policy.devices[0]!.deviceId).toBe("dev-1")
    expect(useCollabSessionStore.getState().host!.approvals).toEqual([])
  })

  it("accepts a known device straight away with its role", async () => {
    useCollabStore
      .getState()
      .recordDeviceSeen(
        { deviceId: "dev-1", name: "Laptop", userName: null },
        1
      )
    useCollabStore.getState().setDeviceRole("dev-1", "viewer")
    await useCollabSessionStore.getState().startHosting()
    handlers.joinRequest!(request())
    await flush()
    expect(g.resolveJoin).toHaveBeenCalledWith("c1", {
      kind: "accept",
      role: "viewer",
    })
  })

  it("refuses licences without collaboration and declined devices", async () => {
    await useCollabSessionStore.getState().startHosting()
    handlers.joinRequest!(
      request({
        licence: { ...request().licence, tier: "free", features: [] },
      })
    )
    await flush()
    expect(g.resolveJoin).toHaveBeenCalledWith("c1", {
      kind: "refuse",
      reason: "no-collaboration-feature",
    })

    handlers.joinRequest!(request({ connId: "c2" }))
    await flush()
    await useCollabSessionStore.getState().declineJoin("c2")
    expect(g.resolveJoin).toHaveBeenLastCalledWith("c2", {
      kind: "refuse",
      reason: "declined",
    })
  })

  it("kicks a connected device the host blocks", async () => {
    useCollabStore
      .getState()
      .recordDeviceSeen(
        { deviceId: "dev-1", name: "Laptop", userName: null },
        1
      )
    await useCollabSessionStore.getState().startHosting()
    useCollabSessionStore.setState((s) => ({
      host: {
        ...s.host!,
        peers: [
          {
            connId: "c1",
            deviceId: "dev-1",
            deviceName: "Laptop",
            userName: null,
            remoteIp: "x",
            status: "accepted",
            role: "operator",
          },
        ],
      },
    }))
    useCollabStore.getState().setDeviceBlocked("dev-1", true)
    expect(g.kickPeer).toHaveBeenCalledWith("c1", "blocked")
  })

  it("forgets an approval when the device leaves", async () => {
    await useCollabSessionStore.getState().startHosting()
    handlers.joinRequest!(request())
    await flush()
    handlers.peerLeft!({ connId: "c1", deviceId: "dev-1" })
    expect(useCollabSessionStore.getState().host!.approvals).toEqual([])
  })

  it("tears down listeners when it stops", async () => {
    await useCollabSessionStore.getState().startHosting()
    await useCollabSessionStore.getState().stopHosting()
    expect(handlers.joinRequest).toBeUndefined()
    expect(g.stopHosting).toHaveBeenCalled()
  })
})

describe("joining", () => {
  const target = { kind: "code" as const, code: "AAAA" }

  it("refuses while a main output is on", async () => {
    useBroadcastStore.setState({
      outputs: [
        { id: "o", enabled: true, mode: "normal" },
      ] as unknown as ReturnType<typeof useBroadcastStore.getState>["outputs"],
    })
    await useCollabSessionStore.getState().join(target, "123456")
    expect(g.join).not.toHaveBeenCalled()
    expect(useCollabSessionStore.getState().error).toMatch(/outputs/)
  })

  it("follows the host's schedule read-only, then keeps a copy", async () => {
    useScheduleStore.setState({
      schedules: [{ ...sunday, id: "mine", name: "Mine" }],
    })
    await useCollabSessionStore.getState().join(target, " 123456 ")
    expect(g.join).toHaveBeenCalledWith(
      expect.objectContaining({ joinCode: "123456", licenceToken: "token" })
    )
    // Main outputs are blocked while joined; stage outputs are not.
    await expect(checkOutputGate("display", "normal")).rejects.toThrow(/host/)
    expect(checkOutputGate("display", "stage")).toBeNull()

    const send = handlers.client!
    send({
      type: "message",
      message: {
        type: "welcome",
        hostId: "h1",
        sessionName: "Main Hall",
        role: "operator",
      },
    })
    send({
      type: "message",
      message: { type: "snapshot", seq: 1, payload: { schedule: sunday } },
    })
    const s = useScheduleStore.getState()
    const sessionId = "collab:h1:sunday"
    expect(s.schedules.map((x) => x.id)).toEqual(["mine", sessionId])
    expect(s.activeScheduleId).toBe(sessionId)

    // Read-only: local edits to the following schedule do nothing.
    const before = useScheduleStore.getState().schedules
    useScheduleStore.getState().renameSchedule(sessionId, "Hacked")
    expect(useScheduleStore.getState().schedules).toBe(before)

    send({
      type: "message",
      message: {
        type: "live",
        seq: 2,
        payload: { scheduleId: "sunday", itemId: "b", slideIndex: 4 },
      },
    })
    expect(useScheduleStore.getState().activeItemIndex).toBe(1)
    expect(useScheduleStore.getState().activeSlideIndex).toBe(4)

    send({
      type: "message",
      message: { type: "kicked", reason: "blocked" },
    })
    send({ type: "disconnected", reason: { kind: "closed" } })
    const client = useCollabSessionStore.getState().client!
    expect(client.status).toBe("ended")
    expect(client.end).toEqual({ kind: "kicked", reason: "blocked" })
    const copy = useScheduleStore
      .getState()
      .schedules.find((x) => x.id === sessionId)!
    expect(copy.collab!.state).toBe("copied")
    expect(checkOutputGate("display", "normal")).toBeNull()
  })

  it("reports a refusal", async () => {
    await useCollabSessionStore.getState().join(target, "000000")
    handlers.client!({
      type: "message",
      message: { type: "refused", reason: "wrong-code" },
    })
    expect(useCollabSessionStore.getState().client!.end).toEqual({
      kind: "refused",
      reason: "wrong-code",
    })
  })

  it("cleans up when the join can't start", async () => {
    g.join.mockRejectedValueOnce(new Error("Invalid connect code"))
    await useCollabSessionStore.getState().join(target, "123456")
    expect(useCollabSessionStore.getState().client).toBeNull()
    expect(useCollabSessionStore.getState().error).toBe("Invalid connect code")
    expect(checkOutputGate("ndi", "normal")).toBeNull()
  })
})

describe("co-hosts", () => {
  const peer = (deviceId: string, connId: string) => ({
    connId,
    deviceId,
    deviceName: deviceId,
    userName: null,
    remoteIp: "x",
    status: "accepted" as const,
    role: "operator",
  })

  async function hostWith(
    devices: [string, "viewer" | "editor" | "operator" | "cohost"][]
  ) {
    for (const [id, role] of devices) {
      useCollabStore
        .getState()
        .recordDeviceSeen({ deviceId: id, name: id, userName: null }, 1)
      useCollabStore.getState().setDeviceRole(id, role)
    }
    await useCollabSessionStore.getState().startHosting()
    useCollabSessionStore.setState((s) => ({
      host: {
        ...s.host!,
        peers: devices.map(([id], i) => peer(id, `c${i}`)),
      },
    }))
  }

  it("applies a co-host's action after re-checking it", async () => {
    await hostWith([
      ["co", "cohost"],
      ["op", "operator"],
    ])
    handlers.peerAction!({
      connId: "c0",
      deviceId: "co",
      action: { type: "setRole", deviceId: "op", role: "viewer" },
    })
    expect(
      useCollabStore.getState().policy.devices.find((d) => d.deviceId === "op")!
        .role
    ).toBe("viewer")
  })

  it("ignores actions from non-co-hosts, mismatched senders and bad input", async () => {
    await hostWith([
      ["co", "cohost"],
      ["op", "operator"],
    ])
    const before = useCollabStore.getState().policy
    const attempts = [
      // An operator trying to block someone.
      {
        connId: "c1",
        deviceId: "op",
        action: { type: "setBlocked", deviceId: "co", blocked: true },
      },
      // Claims to be the co-host's device from another connection.
      {
        connId: "c1",
        deviceId: "co",
        action: { type: "setBlocked", deviceId: "op", blocked: true },
      },
      // A co-host trying to make someone a co-host.
      {
        connId: "c0",
        deviceId: "co",
        action: { type: "setRole", deviceId: "op", role: "cohost" },
      },
      { connId: "c0", deviceId: "co", action: { type: "nonsense" } },
    ]
    for (const attempt of attempts) handlers.peerAction!(attempt)
    expect(useCollabStore.getState().policy).toBe(before)
  })

  it("removes a device for the active service on a co-host's request", async () => {
    useScheduleStore.setState({
      schedules: [sunday],
      activeScheduleId: "sunday",
    })
    await hostWith([
      ["co", "cohost"],
      ["op", "operator"],
    ])
    handlers.peerAction!({
      connId: "c0",
      deviceId: "co",
      action: { type: "setExcluded", deviceId: "op", excluded: true },
    })
    expect(useScheduleStore.getState().schedules[0]!.excludedDeviceIds).toEqual(
      ["op"]
    )
  })

  it("sends admin state to co-hosts only, and clears it on demotion", async () => {
    vi.useFakeTimers()
    try {
      await hostWith([
        ["co", "cohost"],
        ["op", "operator"],
      ])
      await vi.advanceTimersByTimeAsync(200)
      const sentTo = g.sendAdminState.mock.calls.map((c) => c[0])
      expect(sentTo).toContain("c0")
      expect(sentTo).not.toContain("c1")
      const state = g.sendAdminState.mock.calls.at(-1)![1]!
      expect(state.devices.find((d) => d.deviceId === "op")!.manageable).toBe(
        true
      )

      g.sendAdminState.mockClear()
      useCollabStore.getState().setDeviceRole("co", "operator")
      await vi.advanceTimersByTimeAsync(200)
      expect(g.sendAdminState).toHaveBeenCalledWith("c0", null)
    } finally {
      vi.useRealTimers()
    }
  })

  it("records when an accepted device leaves", async () => {
    await hostWith([["op", "operator"]])
    const before = Date.now()
    handlers.peerLeft!({ connId: "c0", deviceId: "op" })
    const seen = useCollabStore.getState().policy.devices[0]!.lastSeenAt!
    expect(seen).toBeGreaterThanOrEqual(before)
  })

  it("as a collaborator, shows admin state and forwards actions", async () => {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    await useCollabSessionStore
      .getState()
      .cohostAction({ type: "approve", connId: "x" })
    expect(g.sendAdminAction).not.toHaveBeenCalled()

    const admin = { serviceName: "Sunday", approvals: [], devices: [] }
    handlers.client!({
      type: "message",
      message: { type: "admin", payload: admin },
    })
    expect(useCollabSessionStore.getState().client!.admin).toEqual(admin)
    await useCollabSessionStore
      .getState()
      .cohostAction({ type: "approve", connId: "x" })
    expect(g.sendAdminAction).toHaveBeenCalledWith({
      type: "approve",
      connId: "x",
    })
  })
})
