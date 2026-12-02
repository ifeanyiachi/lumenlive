import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-store", () => ({ load: vi.fn() }))
/** Labels of the output windows a test pretends are open. */
let openWindows: string[] = []
vi.mock("@tauri-apps/api/window", () => ({
  getAllWindows: vi.fn(async () => openWindows.map((label) => ({ label }))),
  availableMonitors: vi.fn(async () => []),
}))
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
  peerMessage?: Handler<unknown>
  client?: Handler<unknown>
  file?: Handler<unknown>
} = {}

vi.mock("@/services/video-thumbnail", () => ({
  videoThumbnail: vi.fn(async () => "data:image/jpeg;base64,video"),
}))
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
  publishPresence: vi.fn(async () => {}),
  sendOpResult: vi.fn(async () => true),
  sendOp: vi.fn(async () => {}),
  sendPresence: vi.fn(async () => {}),
  sendLive: vi.fn(async () => {}),
  publishResources: vi.fn(async () => {}),
  requestFile: vi.fn(async () => true),
  serveFile: vi.fn(async () => true),
  denyFile: vi.fn(async () => true),
  acceptFile: vi.fn(async (): Promise<string | null> => null),
  cancelFile: vi.fn(async () => {}),
  pathsExist: vi.fn(async (paths: string[]) => paths.map(() => false)),
  listSharedFolder: vi.fn(async (): Promise<unknown[]> => []),
  publishCatalog: vi.fn(async () => {}),
  saveToSharedFolder: vi.fn(
    async (_src: string, folder: string, name: string) => `${folder}/${name}`
  ),
  fileSize: vi.fn(async (): Promise<number | null> => 1234),
  sendUpload: vi.fn(async () => {}),
  pickSharedFolder: vi.fn(async () => null),
  pickFileToSend: vi.fn(async (): Promise<string | null> => null),
  sendThumbs: vi.fn(async () => {}),
  imageThumbnail: vi.fn(
    async (path: string) => `data:image/jpeg;base64,${path.length}`
  ),
  onFileEvent: vi.fn(async (h: Handler<unknown>) => {
    handlers.file = h
    return () => delete handlers.file
  }),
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
  onPeerMessage: vi.fn(async (h: Handler<unknown>) => {
    handlers.peerMessage = h
    return () => delete handlers.peerMessage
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

import { invoke } from "@tauri-apps/api/core"
import { outputWindowLabel } from "@/lib/broadcast-routing"
import * as gateway from "@/services/collab-gateway"
import { checkOutputGate } from "@/services/output-gate"
import { createDefaultPolicy } from "@/lib/collab"
import type { JoinRequestEvent, SessionPresence } from "@/types/collab-session"
import type { ServiceSchedule } from "@/types/schedule"

import { useAlertStore } from "./alert-store"
import { useBroadcastStore } from "./broadcast-store"
import { useCollabEditStore } from "./collab-edit-store"
import { useCollabLiveStore } from "./collab-live-store"
import { useCollabMediaStore } from "./collab-media-store"
import { useMediaStore } from "./media-store"
import { useCollabFilesStore } from "./collab-files-store"
import { answerUpload } from "./collab/host-folder"
import {
  addSharedFile,
  requestThumbs,
  sendFileToHost,
} from "./collab/client-files"
import { usePresentationStore } from "./presentation-store"
import { useSongStore } from "./song-store"
import {
  resumeHostingIfWanted,
  useCollabSessionStore,
} from "./collab-session-store"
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

/** A host presence broadcast (defaults: nobody else, editing open). */
function presence(overrides: Partial<SessionPresence> = {}): SessionPresence {
  return {
    scheduleId: "sunday",
    participants: [],
    locks: [],
    editing: { mode: "collaborators", liveMode: "locked", serviceLive: false },
    ...overrides,
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  const session = useCollabSessionStore.getState()
  if (session.host) await session.stopHosting()
  if (session.client && session.client.status !== "ended") await session.leave()
  useCollabSessionStore.setState({
    host: null,
    client: null,
    error: null,
    outputsTurnedOff: [],
  })
  openWindows = []
  useCollabStore.setState({ policy: createDefaultPolicy("123456") })
  useScheduleStore.setState({
    schedules: [],
    activeScheduleId: null,
    activeItemIndex: null,
    activeSlideIndex: null,
    selectedItemId: null,
    undoHistory: {},
  })
  useBroadcastStore.setState({ outputs: [], isLive: false })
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
    expect(g.publishLive).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: "sunday",
        itemId: "b",
        slideIndex: null,
        output: expect.objectContaining({ onAir: false }),
      })
    )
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

  const withOutputs = (
    outputs: {
      id: string
      name: string
      enabled: boolean
      mode: "normal" | "stage"
    }[]
  ) =>
    useBroadcastStore.setState({
      outputs: outputs.map((o) => ({
        ...o,
        outputType: "display",
        contentSource: { type: "independent" },
      })),
    } as unknown as Partial<ReturnType<typeof useBroadcastStore.getState>>)
  const enabledOf = (id: string) =>
    useBroadcastStore.getState().outputs.find((o) => o.id === id)?.enabled

  beforeEach(() => {
    // Tauri's invoke always returns a promise.
    vi.mocked(invoke).mockResolvedValue(undefined)
  })

  it("switches on-screen main outputs off, then joins", async () => {
    withOutputs([
      { id: "main", name: "Program", enabled: true, mode: "normal" },
      { id: "stage", name: "Stage", enabled: true, mode: "stage" },
    ])
    openWindows = [outputWindowLabel("main"), outputWindowLabel("stage")]
    await useCollabSessionStore.getState().join(target, "123456")

    expect(invoke).toHaveBeenCalledWith("stop_ndi", { outputId: "main" })
    expect(invoke).toHaveBeenCalledWith("close_broadcast_window", {
      outputId: "main",
    })
    // Stage displays face the platform, not the audience: left on.
    expect(invoke).not.toHaveBeenCalledWith("close_broadcast_window", {
      outputId: "stage",
    })
    expect(enabledOf("main")).toBe(false)
    expect(enabledOf("stage")).toBe(true)
    expect(useCollabSessionStore.getState().outputsTurnedOff).toEqual([
      "Program",
    ])
    expect(useCollabSessionStore.getState().error).toBeNull()
    expect(g.join).toHaveBeenCalled()
  })

  it("joins without a notice when no output is on screen", async () => {
    // The default Program output is saved as enabled even with no window.
    withOutputs([
      { id: "main", name: "Program", enabled: true, mode: "normal" },
    ])
    await useCollabSessionStore.getState().join(target, "123456")

    expect(enabledOf("main")).toBe(false)
    expect(useCollabSessionStore.getState().outputsTurnedOff).toEqual([])
    expect(g.join).toHaveBeenCalled()
  })

  it("follows the host's schedule, then keeps a copy", async () => {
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

    // As a viewer, local edits to the following schedule do nothing.
    send({ type: "message", message: { type: "role", role: "viewer" } })
    send({
      type: "message",
      message: { type: "presence", seq: 2, payload: presence() },
    })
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

describe("shared editing: host", () => {
  const peer = (deviceId: string, connId: string, userName: string) => ({
    connId,
    deviceId,
    deviceName: `${deviceId}-pc`,
    userName,
    remoteIp: "x",
    status: "accepted" as const,
    role: "editor",
  })

  /** Host "sunday" with two editors, Ada (c1) and Ben (c2), connected. */
  async function hosting() {
    useScheduleStore.setState({
      schedules: [structuredClone(sunday)],
      activeScheduleId: "sunday",
    })
    for (const id of ["ada", "ben"]) {
      useCollabStore
        .getState()
        .recordDeviceSeen({ deviceId: id, name: id, userName: null }, 1)
      useCollabStore.getState().setDeviceRole(id, "editor")
    }
    await useCollabSessionStore.getState().startHosting()
    useCollabSessionStore.setState((s) => ({
      host: {
        ...s.host!,
        peers: [peer("ada", "c1", "Ada"), peer("ben", "c2", "Ben")],
      },
    }))
  }

  const op = (
    connId: string,
    deviceId: string,
    clientId: string,
    seq: number,
    edit: object
  ) =>
    handlers.peerMessage!({
      connId,
      deviceId,
      kind: "op",
      payload: { clientId, seq, op: { scheduleId: "sunday", ...edit } },
    })

  const items = () =>
    useScheduleStore.getState().schedules[0]!.items.map((i) => i.label)

  it("applies a collaborator's edit and acks it in the next snapshot", async () => {
    vi.useFakeTimers()
    try {
      await hosting()
      op("c1", "ada", "ada-client", 1, {
        type: "updateItem",
        itemId: "a",
        patch: { label: "Welcome" },
        at: 0,
      })
      expect(items()).toEqual(["Welcome", "B"])
      // Not the host's to undo.
      expect(useScheduleStore.getState().undoHistory).toEqual({})
      await vi.advanceTimersByTimeAsync(200)
      const snapshot = g.publishSnapshot.mock.calls.at(-1)![0]
      expect(snapshot.acks).toEqual({ "ada-client": 1 })
      expect(snapshot.schedule!.items[0]!.label).toBe("Welcome")

      // A resend of the same edit is never applied twice.
      op("c1", "ada", "ada-client", 1, {
        type: "appendItem",
        item: { id: "n", type: "header", label: "N", order: 0 },
      })
      expect(items()).toEqual(["Welcome", "B"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the live item on the same item when a collaborator inserts before it", async () => {
    await hosting()
    useScheduleStore.setState({ activeItemIndex: 1 })
    op("c1", "ada", "ada-client", 1, {
      type: "insertItem",
      item: { id: "n", type: "header", label: "N", order: 0 },
      beforeItemId: "a",
    })
    expect(items()).toEqual(["N", "A", "B"])
    expect(useScheduleStore.getState().activeItemIndex).toBe(2)
  })

  it("refuses edits from viewers, to other schedules, and from spoofed client ids", async () => {
    await hosting()
    useCollabStore.getState().setDeviceRole("ben", "viewer")
    op("c2", "ben", "ben-client", 1, {
      type: "removeItems",
      itemIds: ["a"],
    })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c2", {
      type: "rejected",
      seq: 1,
      reason: "not-allowed",
      holderName: null,
    })
    op("c1", "ada", "ada-client", 1, {
      type: "removeItems",
      itemIds: ["a"],
      scheduleId: "other",
    })
    expect(g.sendOpResult).toHaveBeenLastCalledWith(
      "c1",
      expect.objectContaining({ reason: "not-shared" })
    )
    // Ben's connection claiming Ada's client id is ignored outright.
    g.sendOpResult.mockClear()
    op("c2", "ben", "ada-client", 2, {
      type: "removeItems",
      itemIds: ["a"],
    })
    expect(g.sendOpResult).not.toHaveBeenCalled()
    expect(items()).toEqual(["A", "B"])
  })

  it("locks an item while someone edits it, and releases it when they leave", async () => {
    await hosting()
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "presence",
      payload: {
        clientId: "ada-client",
        viewingItemId: "a",
        editingItemId: "a",
      },
    })
    const { presence: p, presenceIndex } = useCollabEditStore.getState()
    expect(p!.locks).toMatchObject([{ itemId: "a", holderName: "Ada" }])
    expect(presenceIndex.a!.lock!.holderId).toBe("ada-client")

    op("c2", "ben", "ben-client", 1, {
      type: "updateItem",
      itemId: "a",
      patch: { label: "Ben's" },
    })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c2", {
      type: "rejected",
      seq: 1,
      reason: "locked",
      holderName: "Ada",
    })
    expect(items()).toEqual(["A", "B"])

    // The host sees it locked too, and can take it over.
    useCollabEditStore.getState().setEditing("sunday", "a")
    expect(useCollabEditStore.getState().presence!.locks[0]!.holderId).toBe(
      "ada-client"
    )
    useCollabEditStore.getState().setEditing("sunday", "a", { takeOver: true })
    expect(useCollabEditStore.getState().presence!.locks[0]!.holderId).toBe(
      "host"
    )
    useCollabEditStore.getState().setEditing("sunday", null)

    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "presence",
      payload: {
        clientId: "ada-client",
        viewingItemId: "a",
        editingItemId: "b",
      },
    })
    expect(useCollabEditStore.getState().presence!.locks).toHaveLength(1)
    handlers.peerLeft!({ connId: "c1", deviceId: "ada" })
    expect(useCollabEditStore.getState().presence!.locks).toEqual([])
  })

  it("holds live edits for approval under host-approves", async () => {
    vi.useFakeTimers()
    try {
      useCollabStore.getState().setLiveEditingMode("host-approves")
      useCollabStore.getState().setApprovalTimeout({ seconds: 10 })
      await hosting()
      useBroadcastStore.setState({ isLive: true })

      op("c1", "ada", "ada-client", 1, {
        type: "updateItem",
        itemId: "a",
        patch: { label: "Approved" },
      })
      op("c2", "ben", "ben-client", 1, {
        type: "updateItem",
        itemId: "b",
        patch: { label: "Declined" },
      })
      op("c2", "ben", "ben-client", 2, {
        type: "removeItems",
        itemIds: ["b"],
      })
      const requests = useCollabEditStore.getState().editRequests
      expect(requests.map((r) => r.summary)).toEqual([
        { action: "updateItem", itemLabel: "A", count: 1 },
        { action: "updateItem", itemLabel: "B", count: 1 },
        { action: "removeItems", itemLabel: "B", count: 1 },
      ])
      expect(g.sendOpResult).toHaveBeenCalledWith("c1", {
        type: "requested",
        seq: 1,
        requestId: requests[0]!.requestId,
      })
      expect(items()).toEqual(["A", "B"])

      useCollabEditStore
        .getState()
        .answerEditRequest(requests[0]!.requestId, true)
      expect(items()).toEqual(["Approved", "B"])
      expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
        type: "approved",
        requestId: requests[0]!.requestId,
      })

      // A co-host can answer too (here: decline Ben's first request).
      useCollabStore.getState().setDeviceRole("ada", "cohost")
      handlers.peerAction!({
        connId: "c1",
        deviceId: "ada",
        action: { type: "declineEdit", requestId: requests[1]!.requestId },
      })
      expect(g.sendOpResult).toHaveBeenLastCalledWith("c2", {
        type: "declined",
        requestId: requests[1]!.requestId,
        reason: "declined",
      })

      // The last one times out; the default policy declines on timeout.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(g.sendOpResult).toHaveBeenLastCalledWith("c2", {
        type: "declined",
        requestId: requests[2]!.requestId,
        reason: "timed-out",
      })
      expect(useCollabEditStore.getState().editRequests).toEqual([])
      expect(items()).toEqual(["Approved", "B"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("publishes presence with the editing rules", async () => {
    vi.useFakeTimers()
    try {
      await hosting()
      useScheduleStore.setState({ selectedItemId: "b" })
      await vi.advanceTimersByTimeAsync(200)
      const p = g.publishPresence.mock.calls.at(-1)![0]
      expect(p.scheduleId).toBe("sunday")
      expect(p.participants).toEqual([
        expect.objectContaining({
          id: "host",
          isHost: true,
          viewingItemId: "b",
        }),
      ])
      expect(p.editing).toEqual({
        mode: "collaborators",
        liveMode: "locked",
        serviceLive: false,
      })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("shared editing: collaborator", () => {
  const sessionId = "collab:h1:sunday"

  async function joined(role = "editor") {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    const send = handlers.client!
    send({
      type: "message",
      message: { type: "welcome", hostId: "h1", sessionName: "Hall", role },
    })
    send({
      type: "message",
      message: { type: "snapshot", seq: 1, payload: { schedule: sunday } },
    })
    send({
      type: "message",
      message: { type: "presence", seq: 2, payload: presence() },
    })
    return send
  }

  const labels = () =>
    useScheduleStore
      .getState()
      .schedules.find((x) => x.id === sessionId)!
      .items.map((i) => i.label)

  it("shows an edit at once, sends it to the host, and settles on the ack", async () => {
    vi.useFakeTimers()
    try {
      const send = await joined()
      expect(g.sendPresence).toHaveBeenCalled()
      const { clientId } = g.sendPresence.mock.calls[0]![0]

      useScheduleStore.getState().updateItem(sessionId, "a", { label: "W" })
      useScheduleStore.getState().updateItem(sessionId, "a", { label: "We" })
      expect(labels()).toEqual(["We", "B"])
      // One op per gesture, after it pauses.
      expect(g.sendOp).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(300)
      expect(g.sendOp).toHaveBeenCalledTimes(1)
      expect(g.sendOp).toHaveBeenCalledWith({
        clientId,
        seq: 1,
        op: expect.objectContaining({
          type: "updateItem",
          scheduleId: "sunday",
          itemId: "a",
          patch: { label: "We" },
        }),
      })

      // A snapshot that doesn't have the edit yet keeps showing it...
      send({
        type: "message",
        message: { type: "snapshot", seq: 3, payload: { schedule: sunday } },
      })
      expect(labels()).toEqual(["We", "B"])
      // ...and the one that acks it is simply the truth.
      const applied = {
        ...sunday,
        items: [{ ...sunday.items[0]!, label: "We" }, sunday.items[1]!],
      }
      send({
        type: "message",
        message: {
          type: "snapshot",
          seq: 4,
          payload: { schedule: applied, acks: { [clientId]: 1 } },
        },
      })
      expect(labels()).toEqual(["We", "B"])
      // Undo is this user's own: it sends the inverse.
      expect(useScheduleStore.getState().undo(sessionId)).toBe(true)
      expect(labels()).toEqual(["A", "B"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("rolls an edit back when the host refuses it", async () => {
    vi.useFakeTimers()
    try {
      const send = await joined()
      useScheduleStore.getState().removeItem(sessionId, "b")
      expect(labels()).toEqual(["A"])
      await vi.advanceTimersByTimeAsync(0)
      expect(g.sendOp).toHaveBeenCalledTimes(1)
      send({
        type: "message",
        message: {
          type: "opResult",
          payload: {
            type: "rejected",
            seq: 1,
            reason: "locked",
            holderName: "Ben",
          },
        },
      })
      expect(labels()).toEqual(["A", "B"])
      expect(useCollabEditStore.getState().notice).toMatchObject({
        kind: "rejected",
        reason: "locked",
        holderName: "Ben",
      })
      expect(useScheduleStore.getState().undoHistory[sessionId]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it("doesn't send what the rules or a lock forbid", async () => {
    vi.useFakeTimers()
    try {
      const send = await joined()
      send({
        type: "message",
        message: {
          type: "presence",
          seq: 3,
          payload: presence({
            locks: [
              {
                itemId: "a",
                holderId: "someone",
                holderName: "Ben",
                since: 0,
                refreshedAt: 0,
              },
            ],
          }),
        },
      })
      useScheduleStore.getState().updateItem(sessionId, "a", { label: "x" })
      expect(labels()).toEqual(["A", "B"])
      await vi.advanceTimersByTimeAsync(0)
      expect(useCollabEditStore.getState().notice).toMatchObject({
        kind: "blocked",
        reason: "locked",
      })

      // Locked while live: nothing goes out.
      send({
        type: "message",
        message: {
          type: "presence",
          seq: 4,
          payload: presence({
            editing: {
              mode: "collaborators",
              liveMode: "locked",
              serviceLive: true,
            },
          }),
        },
      })
      useScheduleStore.getState().updateItem(sessionId, "b", { label: "y" })
      await vi.advanceTimersByTimeAsync(1000)
      expect(labels()).toEqual(["A", "B"])
      expect(g.sendOp).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("sends edits that need approval without showing them", async () => {
    vi.useFakeTimers()
    try {
      const send = await joined()
      send({
        type: "message",
        message: {
          type: "presence",
          seq: 3,
          payload: presence({
            editing: {
              mode: "collaborators",
              liveMode: "host-approves",
              serviceLive: true,
            },
          }),
        },
      })
      useScheduleStore.getState().removeItem(sessionId, "a")
      expect(labels()).toEqual(["A", "B"])
      await vi.advanceTimersByTimeAsync(0)
      expect(g.sendOp).toHaveBeenCalledTimes(1)
      send({
        type: "message",
        message: {
          type: "opResult",
          payload: { type: "requested", seq: 1, requestId: "r1" },
        },
      })
      expect(useCollabEditStore.getState().notice).toMatchObject({
        kind: "requested",
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("reports which item it has open, asking for its lock", async () => {
    await joined()
    g.sendPresence.mockClear()
    useCollabEditStore.getState().setEditing(sessionId, "b")
    await flush()
    expect(g.sendPresence).toHaveBeenCalledWith(
      expect.objectContaining({ editingItemId: "b" })
    )
    // Editors of other (local) schedules don't lock anything.
    useCollabEditStore.getState().setEditing("mine", "x")
    await flush()
    expect(g.sendPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ editingItemId: null })
    )
  })
})

describe("going live together: host", () => {
  const verse = {
    reference: "John 3:16",
    segments: [{ verseNumber: 16, text: "For God so loved the world" }],
  }
  const template = {
    id: "t",
    name: "Parking",
    style: "banner",
    position: "bottom",
    backgroundColor: "#000",
    textColor: "#fff",
    fontSize: 32,
    duration: 0,
    animation: "fade",
  }

  async function hosting(role: "operator" | "viewer" = "operator") {
    useScheduleStore.setState({
      schedules: [structuredClone(sunday)],
      activeScheduleId: "sunday",
    })
    useCollabStore
      .getState()
      .recordDeviceSeen({ deviceId: "ada", name: "ada", userName: null }, 1)
    useCollabStore.getState().setDeviceRole("ada", role)
    await useCollabSessionStore.getState().startHosting()
    useCollabSessionStore.setState((s) => ({
      host: {
        ...s.host!,
        peers: [
          {
            connId: "c1",
            deviceId: "ada",
            deviceName: "ada-pc",
            userName: "Ada",
            remoteIp: "x",
            status: "accepted",
            role,
          },
        ],
      },
    }))
  }

  let ref = 0
  const ask = (action: object) =>
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "live",
      payload: { clientId: "ada-client", ref: ++ref, action },
    })

  beforeEach(() => {
    ref = 0
    useBroadcastStore.setState({
      liveVerse: null,
      liveSlide: null,
      liveMedia: null,
      liveWeb: null,
      blackout: false,
      clearForeground: false,
    })
    useAlertStore.setState({ activeAlerts: [] })
  })

  it("puts an allowed verse straight on screen, and undoes it", async () => {
    await hosting()
    ask({ type: "verse", verse })
    await flush()
    expect(useBroadcastStore.getState().liveVerse?.reference).toBe("John 3:16")
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "liveApplied",
      ref: 1,
      urgent: false,
    })
    const live = useCollabLiveStore.getState()
    expect(live.activity.at(-1)).toMatchObject({
      name: "Ada",
      outcome: "applied",
      summary: { category: "scripture", label: "John 3:16" },
    })
    expect(live.lastPush?.name).toBe("Ada")

    useCollabLiveStore.getState().undoLastPush()
    expect(useBroadcastStore.getState().liveVerse).toBeNull()
    expect(useCollabLiveStore.getState().lastPush).toBeNull()
    expect(useCollabLiveStore.getState().activity.at(-1)!.outcome).toBe(
      "undone"
    )
  })

  it("stops offering undo once the host changes the output itself", async () => {
    await hosting()
    ask({ type: "verse", verse })
    await flush()
    expect(useCollabLiveStore.getState().lastPush).not.toBeNull()
    useBroadcastStore.getState().toggleBlackout()
    expect(useCollabLiveStore.getState().lastPush).toBeNull()
  })

  it("holds an alert for approval, replaces an older request, and shows it when approved", async () => {
    await hosting()
    ask({ type: "alert", template, message: "First" })
    ask({ type: "alert", template, message: "Car with lights on" })
    expect(g.sendOpResult).toHaveBeenCalledWith("c1", {
      type: "liveDenied",
      ref: 1,
      reason: "superseded",
    })
    const [request] = useCollabLiveStore.getState().liveRequests
    expect(request).toMatchObject({
      name: "Ada",
      summary: { category: "alert", label: "Car with lights on" },
    })
    expect(useAlertStore.getState().activeAlerts).toEqual([])

    useCollabLiveStore.getState().answerLiveRequest(request!.requestId, true)
    await flush()
    expect(useAlertStore.getState().activeAlerts[0]!.message).toBe(
      "Car with lights on"
    )
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "liveApproved",
      ref: 2,
    })
    expect(
      useCollabLiveStore.getState().activity.map((e) => e.outcome)
    ).toEqual(["superseded", "approved"])
  })

  it("lets a co-host decline, and times requests out by the policy", async () => {
    vi.useFakeTimers()
    try {
      useCollabStore.getState().setApprovalTimeout({ seconds: 5 })
      await hosting()
      useCollabStore
        .getState()
        .recordDeviceSeen({ deviceId: "co", name: "co", userName: null }, 1)
      useCollabStore.getState().setDeviceRole("co", "cohost")
      useCollabSessionStore.setState((s) => ({
        host: {
          ...s.host!,
          peers: [
            ...s.host!.peers,
            {
              connId: "c2",
              deviceId: "co",
              deviceName: "co-pc",
              userName: "Tunde",
              remoteIp: "y",
              status: "accepted",
              role: "cohost",
            },
          ],
        },
      }))
      ask({ type: "alert", template, message: "One" })
      const [first] = useCollabLiveStore.getState().liveRequests
      handlers.peerAction!({
        connId: "c2",
        deviceId: "co",
        action: { type: "declineLive", requestId: first!.requestId },
      })
      expect(useCollabLiveStore.getState().activity.at(-1)).toMatchObject({
        outcome: "declined",
        by: "Tunde",
      })

      ask({ type: "alert", template, message: "Two" })
      await vi.advanceTimersByTimeAsync(5000)
      expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
        type: "liveDenied",
        ref: 2,
        reason: "timed-out",
      })
      expect(useAlertStore.getState().activeAlerts).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it("pushes urgently for devices with urgent push, and tells the host", async () => {
    useCollabStore.getState().setUrgentPushEnabled(true)
    await hosting()
    useCollabStore.getState().setDeviceUrgentPush("ada", true)
    ask({ type: "alert", template, message: "Fire exit" })
    await flush()
    expect(useAlertStore.getState().activeAlerts[0]!.message).toBe("Fire exit")
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "liveApplied",
      ref: 1,
      urgent: true,
    })
    expect(useCollabLiveStore.getState().pushNotice).toMatchObject({
      name: "Ada",
    })
  })

  it("refuses viewers and items that can't go live", async () => {
    await hosting("viewer")
    ask({ type: "verse", verse })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "liveDenied",
      ref: 1,
      reason: "not-allowed",
    })
    useCollabStore.getState().setDeviceRole("ada", "operator")
    ask({ type: "item", scheduleId: "sunday", itemId: "a", slideIndex: null })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "liveDenied",
      ref: 2,
      reason: "unavailable",
    })
    expect(useBroadcastStore.getState().liveVerse).toBeNull()
  })
})

describe("going live together: collaborator", () => {
  const verse = {
    reference: "Psalm 23:1",
    segments: [{ verseNumber: 1, text: "The Lord is my shepherd" }],
  }

  async function joined() {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    const send = handlers.client!
    send({
      type: "message",
      message: {
        type: "welcome",
        hostId: "h1",
        sessionName: "Hall",
        role: "operator",
      },
    })
    send({
      type: "message",
      message: { type: "snapshot", seq: 1, payload: { schedule: sunday } },
    })
    return send
  }

  it("sends a staged verse to the host instead of taking it locally", async () => {
    const send = await joined()
    useBroadcastStore.getState().setLiveVerse(verse, "manual")
    useBroadcastStore.getState().takeToLive()
    await flush()
    expect(useBroadcastStore.getState().liveVerse).toBeNull()
    expect(g.sendLive).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 1, action: { type: "verse", verse } })
    )
    send({
      type: "message",
      message: {
        type: "opResult",
        payload: { type: "liveRequested", ref: 1, requestId: "r1" },
      },
    })
    expect(useCollabLiveStore.getState().waiting).toEqual({
      ref: 1,
      requestId: "r1",
    })
    send({
      type: "message",
      message: {
        type: "opResult",
        payload: { type: "liveDenied", ref: 1, reason: "declined" },
      },
    })
    expect(useCollabLiveStore.getState().waiting).toBeNull()
    expect(useCollabLiveStore.getState().notice).toMatchObject({
      kind: "denied",
      reason: "declined",
    })
  })

  it("asks for a shared schedule item by the host's ids", async () => {
    await joined()
    useScheduleStore.setState({ activeItemIndex: 1, activeSlideIndex: 3 })
    useBroadcastStore.setState({
      previewVerse: verse,
      previewSource: "schedule",
      previewPending: true,
    })
    useBroadcastStore.getState().takeToLive()
    await flush()
    expect(g.sendLive).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: {
          type: "item",
          scheduleId: "sunday",
          itemId: "b",
          slideIndex: 3,
        },
      })
    )
  })

  it("leaves on-air to the host, and asks for blank/clear", async () => {
    await joined()
    useBroadcastStore.getState().setLive(true)
    expect(useBroadcastStore.getState().isLive).toBe(false)
    expect(useCollabLiveStore.getState().notice).toMatchObject({
      kind: "blocked",
      reason: "host-owns-output",
    })
    useBroadcastStore.getState().toggleBlackout()
    await flush()
    expect(useBroadcastStore.getState().blackout).toBe(false)
    expect(g.sendLive).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: { type: "visibility", blackout: true },
      })
    )
  })

  it("mirrors the host's output, and goes off air on leaving", async () => {
    const send = await joined()
    send({
      type: "message",
      message: {
        type: "live",
        seq: 2,
        payload: {
          scheduleId: "sunday",
          itemId: null,
          slideIndex: null,
          output: {
            onAir: true,
            blackout: false,
            clear: false,
            verse,
            versePages: null,
            versePageIndex: 0,
            slide: null,
            media: null,
            web: null,
          },
        },
      },
    })
    expect(useBroadcastStore.getState().isLive).toBe(true)
    expect(useBroadcastStore.getState().liveVerse).toEqual(verse)
    await useCollabSessionStore.getState().leave()
    expect(useBroadcastStore.getState().isLive).toBe(false)
    expect(useBroadcastStore.getState().liveVerse).toBeNull()
  })
})

describe("staying connected", () => {
  const FP = "ab".repeat(32)
  const discoveredHost = {
    hostId: "h1",
    sessionName: "Hall",
    addresses: ["192.168.1.20", "10.0.0.5"],
    port: 47613,
    fingerprint: FP,
    protocolVersion: 2,
  }
  const target = {
    kind: "discovered" as const,
    ip: "192.168.1.20",
    port: 47613,
    fingerprint: FP,
  }

  beforeEach(() => {
    useCollabStore.setState({ knownHosts: {}, resumeHosting: false })
  })

  async function joinedVia(send = handlers) {
    await useCollabSessionStore
      .getState()
      .join(target, "123456", discoveredHost)
    send.client!({
      type: "connected",
      fingerprint: FP,
      ip: "192.168.1.20",
      port: 47613,
    })
    send.client!({
      type: "message",
      message: {
        type: "welcome",
        hostId: "h1",
        sessionName: "Hall",
        role: "editor",
      },
    })
    send.client!({
      type: "message",
      message: { type: "snapshot", seq: 1, payload: { schedule: sunday } },
    })
    return send.client!
  }

  it("remembers the host and its certificate after joining", async () => {
    await joinedVia()
    expect(useCollabStore.getState().knownHosts.h1).toMatchObject({
      fingerprint: FP,
      addresses: [{ ip: "192.168.1.20", port: 47613 }],
    })
  })

  it("tries the host's other addresses when the first doesn't answer", async () => {
    await useCollabSessionStore
      .getState()
      .join(target, "123456", discoveredHost)
    handlers.client!({
      type: "disconnected",
      reason: { kind: "unreachable", message: "timed out" },
    })
    expect(g.join).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { ...target, ip: "10.0.0.5" } })
    )
    expect(useCollabSessionStore.getState().client!.status).toBe("connecting")
    handlers.client!({
      type: "disconnected",
      reason: { kind: "unreachable", message: "timed out" },
    })
    expect(useCollabSessionStore.getState().client!.status).toBe("ended")
  })

  it("refuses a known host whose certificate changed", async () => {
    useCollabStore.setState({
      knownHosts: {
        h1: {
          hostId: "h1",
          name: "Hall",
          fingerprint: "cd".repeat(32),
          addresses: [],
          lastJoinedAt: 1,
        },
      },
    })
    await useCollabSessionStore
      .getState()
      .join(target, "123456", discoveredHost)
    expect(g.join).not.toHaveBeenCalled()
    expect(useCollabSessionStore.getState().error).toMatch(/certificate/)
  })

  it("reconnects to the same host after a drop and resends unacknowledged edits", async () => {
    vi.useFakeTimers()
    try {
      const send = await joinedVia()
      const sessionId = "collab:h1:sunday"
      useScheduleStore.getState().updateItem(sessionId, "a", { label: "Mine" })
      await vi.advanceTimersByTimeAsync(300)
      expect(g.sendOp).toHaveBeenCalledTimes(1)

      send({ type: "disconnected", reason: { kind: "closed" } })
      const client = useCollabSessionStore.getState().client!
      expect(client.status).toBe("reconnecting")
      // The session schedule stays, still showing the edit.
      expect(
        useScheduleStore.getState().schedules.find((x) => x.id === sessionId)!
          .items[0]!.label
      ).toBe("Mine")

      g.join.mockClear()
      await vi.advanceTimersByTimeAsync(1000)
      expect(g.join).toHaveBeenCalledWith(
        expect.objectContaining({
          target: {
            kind: "discovered",
            ip: "192.168.1.20",
            port: 47613,
            fingerprint: FP,
          },
          joinCode: "123456",
        })
      )
      send({
        type: "connected",
        fingerprint: FP,
        ip: "192.168.1.20",
        port: 47613,
      })
      send({
        type: "message",
        message: {
          type: "welcome",
          hostId: "h1",
          sessionName: "Hall",
          role: "editor",
        },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(useCollabSessionStore.getState().client!.status).toBe("joined")
      expect(g.sendOp).toHaveBeenCalledTimes(2)
      expect(g.sendOp.mock.calls[1]![0]).toEqual(g.sendOp.mock.calls[0]![0])
    } finally {
      vi.useRealTimers()
    }
  })

  it("never reconnects past a certificate mismatch, and gives up eventually", async () => {
    vi.useFakeTimers()
    try {
      let send = await joinedVia()
      send({ type: "disconnected", reason: { kind: "certificate-mismatch" } })
      expect(useCollabSessionStore.getState().client!.status).toBe("ended")

      await useCollabSessionStore.getState().leave()
      send = await joinedVia()
      send({ type: "disconnected", reason: { kind: "timed-out" } })
      for (let i = 0; i < 200; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        if (useCollabSessionStore.getState().client!.status === "ended") break
        send({
          type: "disconnected",
          reason: { kind: "unreachable", message: "x" },
        })
      }
      expect(useCollabSessionStore.getState().client!.end).toEqual({
        kind: "disconnected",
        reason: { kind: "unreachable", message: "x" },
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("lets leave stop a reconnect", async () => {
    vi.useFakeTimers()
    try {
      const send = await joinedVia()
      send({ type: "disconnected", reason: { kind: "closed" } })
      await useCollabSessionStore.getState().leave()
      g.join.mockClear()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(g.join).not.toHaveBeenCalled()
      expect(useCollabSessionStore.getState().client!.status).toBe("ended")
    } finally {
      vi.useRealTimers()
    }
  })

  it("host: the same device keeps its id on a new connection; another device can't take it", async () => {
    useScheduleStore.setState({
      schedules: [structuredClone(sunday)],
      activeScheduleId: "sunday",
    })
    for (const id of ["ada", "ben"]) {
      useCollabStore
        .getState()
        .recordDeviceSeen({ deviceId: id, name: id, userName: null }, 1)
      useCollabStore.getState().setDeviceRole(id, "editor")
    }
    await useCollabSessionStore.getState().startHosting()
    const peer = (connId: string, deviceId: string) => ({
      connId,
      deviceId,
      deviceName: deviceId,
      userName: null,
      remoteIp: "x",
      status: "accepted" as const,
      role: "editor",
    })
    useCollabSessionStore.setState((s) => ({
      host: {
        ...s.host!,
        peers: [peer("old", "ada"), peer("new", "ada"), peer("b", "ben")],
      },
    }))
    const op = (connId: string, deviceId: string, seq: number, label: string) =>
      handlers.peerMessage!({
        connId,
        deviceId,
        kind: "op",
        payload: {
          clientId: "ada-client",
          seq,
          op: {
            type: "updateItem",
            scheduleId: "sunday",
            itemId: "a",
            patch: { label },
          },
        },
      })
    const label = () =>
      useScheduleStore.getState().schedules[0]!.items[0]!.label
    op("old", "ada", 1, "one")
    op("new", "ada", 1, "resent") // a resend of seq 1: ignored
    expect(label()).toBe("one")
    op("new", "ada", 2, "two")
    expect(label()).toBe("two")
    op("b", "ben", 3, "stolen")
    expect(label()).toBe("two")
    // The old connection finally times out: Ada keeps her id and acks.
    handlers.peerLeft!({ connId: "old", deviceId: "ada" })
    op("new", "ada", 3, "three")
    expect(label()).toBe("three")
  })

  it("hosts again on launch when it was hosting at close", async () => {
    useCollabStore.setState({ resumeHosting: true })
    await resumeHostingIfWanted()
    expect(g.startHosting).toHaveBeenCalled()
    expect(useCollabStore.getState().resumeHosting).toBe(true)
    await useCollabSessionStore.getState().stopHosting()
    expect(useCollabStore.getState().resumeHosting).toBe(false)
    g.startHosting.mockClear()
    await resumeHostingIfWanted()
    expect(g.startHosting).not.toHaveBeenCalled()
  })
})

describe("media sync", () => {
  const video = {
    id: "v",
    type: "media" as const,
    label: "Intro video",
    order: 0,
    mediaAssetId: "asset-v",
    cachedFilePath: "D:/ada/intro.mp4",
    cachedMediaType: "video" as const,
  }

  const peer = {
    connId: "c1",
    deviceId: "ada",
    deviceName: "ada-pc",
    userName: "Ada",
    remoteIp: "x",
    status: "accepted" as const,
    role: "operator",
  }

  beforeEach(() => {
    useMediaStore.setState({ assets: [] })
    useSongStore.setState({ songs: [] })
  })

  async function hosting() {
    useScheduleStore.setState({
      schedules: [structuredClone(sunday)],
      activeScheduleId: "sunday",
    })
    useCollabStore
      .getState()
      .recordDeviceSeen({ deviceId: "ada", name: "ada", userName: null }, 1)
    await useCollabSessionStore.getState().startHosting()
    useCollabSessionStore.setState((s) => ({
      host: { ...s.host!, peers: [peer] },
    }))
    await flush()
  }

  const addVideo = (resources?: object) =>
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "op",
      payload: {
        clientId: "ada-client",
        seq: 1,
        op: { type: "appendItem", scheduleId: "sunday", item: video },
        ...(resources ? { resources } : {}),
      },
    })

  it("host: fetches a collaborator's new media, and keeps it off air until it arrives", async () => {
    await hosting()
    addVideo()
    await flush()
    expect(g.requestFile).toHaveBeenCalledWith("c1", expect.any(String), {
      mediaAssetId: "asset-v",
    })
    const transferId = g.requestFile.mock.calls[0]![1]
    expect(useCollabMediaStore.getState().status["asset-v"]).toMatchObject({
      state: "waiting",
    })

    // Not on air while it's copying.
    const index = useScheduleStore
      .getState()
      .schedules[0]!.items.findIndex((i) => i.id === "v")
    await useScheduleStore.getState().presentLive(index)
    expect(useBroadcastStore.getState().liveMedia).toBeNull()
    expect(useCollabMediaStore.getState().blocked?.label).toBe("Intro video")

    handlers.file!({
      connId: "c1",
      event: {
        kind: "offer",
        transferId,
        hash: "ab".repeat(32),
        size: 1000,
        name: "intro.mp4",
      },
    })
    await flush()
    expect(g.acceptFile).toHaveBeenCalledWith(
      "c1",
      transferId,
      "ab".repeat(32),
      1000,
      "mp4"
    )
    handlers.file!({
      connId: "c1",
      event: { kind: "progress", transferId, received: 400, size: 1000 },
    })
    expect(useCollabMediaStore.getState().status["asset-v"]).toEqual({
      state: "syncing",
      received: 400,
      size: 1000,
    })
    handlers.file!({
      connId: "c1",
      event: {
        kind: "done",
        transferId,
        hash: "ab".repeat(32),
        path: "C:/app/collab/media/ab.mp4",
      },
    })
    await flush()
    expect(useMediaStore.getState().assets).toEqual([
      expect.objectContaining({
        id: "asset-v",
        filePath: "C:/app/collab/media/ab.mp4",
        type: "video",
      }),
    ])
    expect(useCollabMediaStore.getState().status["asset-v"]!.state).toBe(
      "ready"
    )
  })

  it("host: refuses files over the size limit", async () => {
    useCollabStore.getState().setMediaSyncMaxMb(1)
    await hosting()
    addVideo()
    await flush()
    const transferId = g.requestFile.mock.calls[0]![1]
    handlers.file!({
      connId: "c1",
      event: {
        kind: "offer",
        transferId,
        hash: "ab".repeat(32),
        size: 5 * 1024 * 1024,
        name: "big.mp4",
      },
    })
    await flush()
    expect(g.acceptFile).not.toHaveBeenCalled()
    expect(useCollabMediaStore.getState().status["asset-v"]!.state).toBe(
      "too-large"
    )
  })

  it("host: serves only media the shared schedule uses", async () => {
    await hosting()
    useScheduleStore.setState((s) => ({
      schedules: [
        { ...s.schedules[0]!, items: [...s.schedules[0]!.items, video] },
      ],
    }))
    useMediaStore.setState({
      assets: [
        {
          id: "asset-v",
          name: "Intro",
          type: "video",
          filePath: "E:/library/intro.mp4",
          fileSize: 1,
          tags: [],
          addedAt: 0,
        },
      ],
    })
    handlers.file!({
      connId: "c1",
      event: {
        kind: "request",
        transferId: "t1",
        key: { mediaAssetId: "asset-v" },
      },
    })
    handlers.file!({
      connId: "c1",
      event: {
        kind: "request",
        transferId: "t2",
        key: { mediaAssetId: "private" },
      },
    })
    await flush()
    expect(g.serveFile).toHaveBeenCalledWith("c1", "t1", "E:/library/intro.mp4")
    expect(g.denyFile).toHaveBeenCalledWith("c1", "t2", "not-shared")
  })

  it("host: adds the songs a collaborator's item brings", async () => {
    await hosting()
    const song = {
      id: "song-9",
      title: "New Song",
      sections: [],
      arrangements: [
        { id: "a", name: "Default", isDefault: true, sequence: [] },
      ],
    }
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "op",
      payload: {
        clientId: "ada-client",
        seq: 1,
        op: {
          type: "appendItem",
          scheduleId: "sunday",
          item: {
            id: "s",
            type: "song",
            label: "New Song",
            songId: "song-9",
            cachedTitle: "New Song",
          },
        },
        resources: { songs: [song], presentations: [], themes: [] },
      },
    })
    expect(useSongStore.getState().songs.map((s) => s.id)).toEqual(["song-9"])
  })

  it("collaborator: fetches the host's media and takes the host's songs", async () => {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    const send = handlers.client!
    send({
      type: "message",
      message: {
        type: "welcome",
        hostId: "h1",
        sessionName: "Hall",
        role: "operator",
      },
    })
    await flush()
    send({
      type: "message",
      message: {
        type: "snapshot",
        seq: 1,
        payload: { schedule: { ...sunday, items: [...sunday.items, video] } },
      },
    })
    await flush()
    expect(g.requestFile).toHaveBeenCalledWith(null, expect.any(String), {
      mediaAssetId: "asset-v",
    })
    send({
      type: "message",
      message: {
        type: "resources",
        seq: 2,
        payload: {
          songs: [
            {
              id: "host-song",
              title: "Host Song",
              sections: [],
              arrangements: [{ id: "a", isDefault: true }],
            },
            { id: "broken" },
          ],
          presentations: [],
          themes: [],
        },
      },
    })
    expect(useSongStore.getState().songs.map((s) => s.id)).toEqual([
      "host-song",
    ])
  })
})

describe("media sync: files nobody announced", () => {
  const video = {
    id: "v",
    type: "media" as const,
    label: "Old video",
    order: 0,
    mediaAssetId: "asset-old",
    cachedFilePath: "D:/someone/old.mp4",
    cachedMediaType: "video" as const,
  }
  const peer = (connId: string, deviceId: string) => ({
    connId,
    deviceId,
    deviceName: deviceId,
    userName: null,
    remoteIp: "x",
    status: "accepted" as const,
    role: "operator",
  })
  const url = (path: string) =>
    `http://asset.localhost/${encodeURIComponent(path)}`

  beforeEach(() => {
    useMediaStore.setState({ assets: [] })
    usePresentationStore.setState({ presentations: [] })
  })

  it("host: asks each collaborator in turn for a media item it already had", async () => {
    useScheduleStore.setState({
      schedules: [{ ...structuredClone(sunday), items: [video] }],
      activeScheduleId: "sunday",
    })
    await useCollabSessionStore.getState().startHosting()
    await flush()
    // Nobody connected yet: nobody to ask.
    expect(g.requestFile).not.toHaveBeenCalled()

    g.listPeers.mockResolvedValueOnce([peer("c1", "ada"), peer("c2", "ben")])
    handlers.joinRequest!(request({ connId: "c2", deviceId: "ben" }))
    await flush()
    await flush()
    expect(g.requestFile).toHaveBeenCalledTimes(1)
    const [first, firstId] = g.requestFile.mock.calls[0]!
    // The first one doesn't have it: the next is asked.
    handlers.file!({
      connId: first,
      event: { kind: "unavailable", transferId: firstId, reason: "not-shared" },
    })
    await flush()
    expect(g.requestFile).toHaveBeenCalledTimes(2)
    const [second] = g.requestFile.mock.calls[1]!
    expect(new Set([first, second])).toEqual(new Set(["c1", "c2"]))

    // Nobody had it; nobody is asked again for it.
    handlers.file!({
      connId: second,
      event: {
        kind: "unavailable",
        transferId: g.requestFile.mock.calls[1]![1],
        reason: "not-shared",
      },
    })
    useScheduleStore.getState().renameSchedule("sunday", "Again")
    await new Promise((r) => setTimeout(r, 200))
    expect(g.requestFile).toHaveBeenCalledTimes(2)
    expect(useCollabMediaStore.getState().status["asset-old"]!.state).toBe(
      "unavailable"
    )
  })

  it("doesn't fetch a file that's already on this machine", async () => {
    g.pathsExist.mockImplementation(async (paths: string[]) =>
      paths.map(() => true)
    )
    try {
      useScheduleStore.setState({
        schedules: [{ ...structuredClone(sunday), items: [video] }],
        activeScheduleId: "sunday",
      })
      await useCollabSessionStore.getState().startHosting()
      g.listPeers.mockResolvedValueOnce([peer("c1", "ada")])
      handlers.joinRequest!(request({ connId: "c1", deviceId: "ada" }))
      await flush()
      await flush()
      expect(g.pathsExist).toHaveBeenCalledWith(["D:/someone/old.mp4"])
      expect(g.requestFile).not.toHaveBeenCalled()
    } finally {
      g.pathsExist.mockImplementation(async (paths: string[]) =>
        paths.map(() => false)
      )
    }
  })

  it("collaborator: fetches the images in the host's slides and re-points them", async () => {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    const send = handlers.client!
    send({
      type: "message",
      message: {
        type: "welcome",
        hostId: "h1",
        sessionName: "Hall",
        role: "operator",
      },
    })
    await flush()
    const deck = {
      id: "deck",
      name: "Announcements",
      createdAt: 0,
      updatedAt: 0,
      slides: [
        {
          id: "s1",
          background: { type: "solid", color: "#000" },
          elements: [
            { id: "e1", type: "image", imageUrl: url("E:/host/logo.png") },
          ],
        },
      ],
    }
    send({
      type: "message",
      message: {
        type: "resources",
        seq: 2,
        payload: { songs: [], presentations: [deck], themes: [] },
      },
    })
    await flush()
    expect(g.requestFile).toHaveBeenCalledWith(null, expect.any(String), {
      path: "E:/host/logo.png",
    })
    const transferId = g.requestFile.mock.calls.at(-1)![1]
    handlers.file!({
      connId: null,
      event: {
        kind: "offer",
        transferId,
        hash: "cd".repeat(32),
        size: 10,
        name: "logo.png",
      },
    })
    await flush()
    handlers.file!({
      connId: null,
      event: {
        kind: "done",
        transferId,
        hash: "cd".repeat(32),
        path: "C:/app/collab/media/cd.png",
      },
    })
    const stored = usePresentationStore
      .getState()
      .presentations.find((p) => p.id === "deck")!
    const el = stored.slides[0]!.elements[0] as { imageUrl: string }
    expect(el.imageUrl).not.toContain("E%3A%2Fhost")
    expect(el.imageUrl).toContain("collab")
  })

  it("serves a slide file only when the shared schedule's deck uses it", async () => {
    usePresentationStore.setState({
      presentations: [
        {
          id: "deck",
          name: "Deck",
          createdAt: 0,
          updatedAt: 0,
          slides: [
            {
              id: "s1",
              background: { type: "solid", color: "#000" },
              elements: [
                { id: "e", type: "image", imageUrl: url("E:/host/logo.png") },
              ],
            },
          ],
        } as never,
      ],
    })
    useScheduleStore.setState({
      schedules: [
        {
          ...structuredClone(sunday),
          items: [
            {
              id: "d",
              type: "slide",
              label: "Deck",
              order: 0,
              presentationId: "deck",
              slideIndex: 0,
            },
          ],
        },
      ],
      activeScheduleId: "sunday",
    })
    await useCollabSessionStore.getState().startHosting()
    handlers.file!({
      connId: "c1",
      event: {
        kind: "request",
        transferId: "t1",
        key: { path: "E:/host/logo.png" },
      },
    })
    handlers.file!({
      connId: "c1",
      event: {
        kind: "request",
        transferId: "t2",
        key: { path: "C:/Windows/win.ini" },
      },
    })
    await flush()
    expect(g.serveFile).toHaveBeenCalledWith("c1", "t1", "E:/host/logo.png")
    expect(g.denyFile).toHaveBeenCalledWith("c1", "t2", "not-shared")
  })
})

describe("the host's shared folder", () => {
  const folderFile = {
    rel: "Videos/intro.mp4",
    path: "E:/Shared/Videos/intro.mp4",
    name: "intro.mp4",
    size: 5000,
    mediaType: "video" as const,
    modifiedMs: 1,
  }

  beforeEach(() => {
    useCollabStore.setState({ sharedFolder: "E:/Shared" })
    useMediaStore.setState({ assets: [] })
    g.listSharedFolder.mockResolvedValue([folderFile])
  })

  async function hostingWithAda(role: "operator" | "viewer" = "operator") {
    useScheduleStore.setState({
      schedules: [structuredClone(sunday)],
      activeScheduleId: "sunday",
    })
    useCollabStore
      .getState()
      .recordDeviceSeen({ deviceId: "ada", name: "ada", userName: null }, 1)
    useCollabStore.getState().setDeviceRole("ada", role)
    await useCollabSessionStore.getState().startHosting()
    useCollabSessionStore.setState((st) => ({
      host: {
        ...st.host!,
        peers: [
          {
            connId: "c1",
            deviceId: "ada",
            deviceName: "ada-pc",
            userName: "Ada",
            remoteIp: "x",
            status: "accepted",
            role,
          },
        ],
      },
    }))
    await flush()
    await flush()
  }

  it("host: publishes the folder's catalog without its paths", async () => {
    await hostingWithAda()
    expect(g.listSharedFolder).toHaveBeenCalledWith("E:/Shared")
    expect(g.publishCatalog).toHaveBeenCalledWith({
      folderName: "Shared",
      files: [
        {
          rel: "Videos/intro.mp4",
          name: "intro.mp4",
          size: 5000,
          mediaType: "video",
          modifiedMs: 1,
        },
      ],
    })
  })

  it("host: plays a shared-folder item from its own copy, and refuses unknown files", async () => {
    await hostingWithAda()
    const item = (sharedFile: string, id: string) => ({
      id,
      type: "media",
      label: "intro",
      mediaAssetId: `asset-${id}`,
      sharedFile,
      cachedMediaType: "video",
    })
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "op",
      payload: {
        clientId: "ada-client",
        seq: 1,
        op: {
          type: "appendItem",
          scheduleId: "sunday",
          item: item("Videos/intro.mp4", "x"),
        },
      },
    })
    const added = useScheduleStore
      .getState()
      .schedules[0]!.items.find((i) => i.id === "x")
    expect(added).toMatchObject({
      cachedFilePath: "E:/Shared/Videos/intro.mp4",
    })
    await flush()
    // Its file is right here: nothing to fetch.
    g.pathsExist.mockClear()

    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "op",
      payload: {
        clientId: "ada-client",
        seq: 2,
        op: {
          type: "appendItem",
          scheduleId: "sunday",
          item: item("../../Windows/win.ini", "y"),
        },
      },
    })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "rejected",
      seq: 2,
      reason: "invalid",
      holderName: null,
    })
    expect(
      useScheduleStore.getState().schedules[0]!.items.some((i) => i.id === "y")
    ).toBe(false)
  })

  it("host: takes an offered file into the folder once approved", async () => {
    await hostingWithAda()
    const uploadId = "0123456789abcdef"
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "upload",
      payload: {
        clientId: "ada-client",
        uploadId,
        name: "welcome.png",
        size: 300,
        mediaType: "image",
      },
    })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "uploadRequested",
      uploadId,
    })
    expect(useCollabFilesStore.getState().pendingUploads).toMatchObject([
      { fromName: "Ada", name: "welcome.png" },
    ])

    answerUpload(uploadId, true)
    await flush()
    expect(g.requestFile).toHaveBeenLastCalledWith("c1", expect.any(String), {
      uploadId,
    })
    const transferId = g.requestFile.mock.calls.at(-1)![1]
    handlers.file!({
      connId: "c1",
      event: {
        kind: "offer",
        transferId,
        hash: "ef".repeat(32),
        size: 300,
        name: "welcome.png",
      },
    })
    await flush()
    g.listSharedFolder.mockResolvedValue([
      folderFile,
      {
        rel: "welcome.png",
        path: "E:/Shared/welcome.png",
        name: "welcome.png",
        size: 300,
        mediaType: "image" as const,
        modifiedMs: 2,
      },
    ])
    handlers.file!({
      connId: "c1",
      event: {
        kind: "done",
        transferId,
        hash: "ef".repeat(32),
        path: "C:/app/collab/media/ef.png",
      },
    })
    await flush()
    await flush()
    expect(g.saveToSharedFolder).toHaveBeenCalledWith(
      "C:/app/collab/media/ef.png",
      "E:/Shared",
      "welcome.png"
    )
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "uploadDone",
      uploadId,
      rel: "welcome.png",
    })
  })

  it("host: answers preview requests for files in the folder only, once each", async () => {
    g.listSharedFolder.mockResolvedValue([
      folderFile,
      {
        rel: "welcome.png",
        path: "E:/Shared/welcome.png",
        name: "welcome.png",
        size: 300,
        mediaType: "image",
        modifiedMs: 2,
      },
    ])
    await hostingWithAda()
    const ask = (rels: string[]) =>
      handlers.peerMessage!({
        connId: "c1",
        deviceId: "ada",
        kind: "thumbs",
        payload: { rels },
      })
    ask(["welcome.png", "Videos/intro.mp4", "../secret.png"])
    await flush()
    await flush()
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "thumbs",
      thumbs: [
        {
          rel: "welcome.png",
          modifiedMs: 2,
          dataUrl: "data:image/jpeg;base64,21",
        },
        {
          rel: "Videos/intro.mp4",
          modifiedMs: 1,
          dataUrl: "data:image/jpeg;base64,video",
        },
      ],
    })
    expect(g.imageThumbnail).toHaveBeenCalledTimes(1)
    ask(["welcome.png"])
    await flush()
    await flush()
    // Made once, served from the cache after.
    expect(g.imageThumbnail).toHaveBeenCalledTimes(1)
  })

  it("host: viewers can't send files, and declines reach the sender", async () => {
    await hostingWithAda("viewer")
    handlers.peerMessage!({
      connId: "c1",
      deviceId: "ada",
      kind: "upload",
      payload: {
        clientId: "ada-client",
        uploadId: "aaaaaaaaaaaaaaaa",
        name: "x.png",
        size: 1,
        mediaType: "image",
      },
    })
    expect(g.sendOpResult).toHaveBeenLastCalledWith("c1", {
      type: "uploadDeclined",
      uploadId: "aaaaaaaaaaaaaaaa",
      reason: "not-allowed",
    })
    expect(useCollabFilesStore.getState().pendingUploads).toEqual([])
  })

  it("collaborator: sees the catalog, adds a shared file, and serves only what it offered", async () => {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    const send = handlers.client!
    send({
      type: "message",
      message: {
        type: "welcome",
        hostId: "h1",
        sessionName: "Hall",
        role: "operator",
      },
    })
    send({
      type: "message",
      message: { type: "snapshot", seq: 1, payload: { schedule: sunday } },
    })
    send({
      type: "message",
      message: {
        type: "catalog",
        seq: 2,
        payload: {
          folderName: "Shared",
          files: [{ ...folderFile, path: undefined }],
        },
      },
    })
    const catalog = useCollabFilesStore.getState().catalog!
    expect(catalog.files.map((f) => f.rel)).toEqual(["Videos/intro.mp4"])
    expect(catalog.files[0]).not.toHaveProperty("path")

    addSharedFile(catalog.files[0]!, "collab:h1:sunday")
    const added = useScheduleStore
      .getState()
      .schedules.find((x) => x.id === "collab:h1:sunday")!
      .items.at(-1)!
    expect(added).toMatchObject({
      type: "media",
      label: "intro",
      sharedFile: "Videos/intro.mp4",
    })

    g.pickFileToSend.mockResolvedValueOnce("D:/ada/slides/welcome.png")
    await sendFileToHost()
    await flush()
    const offer = g.sendUpload.mock.calls.at(-1)![0] as {
      uploadId: string
    }
    expect(offer).toMatchObject({
      name: "welcome.png",
      size: 1234,
      mediaType: "image",
    })
    handlers.file!({
      connId: null,
      event: {
        kind: "request",
        transferId: "t1",
        key: { uploadId: offer.uploadId },
      },
    })
    handlers.file!({
      connId: null,
      event: {
        kind: "request",
        transferId: "t2",
        key: { uploadId: "ffffffffffffffff" },
      },
    })
    await flush()
    expect(g.serveFile).toHaveBeenCalledWith(
      null,
      "t1",
      "D:/ada/slides/welcome.png"
    )
    expect(g.denyFile).toHaveBeenCalledWith(null, "t2", "not-shared")
  })

  it("collaborator: asks for each preview once and keeps the host's answer", async () => {
    await useCollabSessionStore
      .getState()
      .join({ kind: "code", code: "AAAA" }, "123456")
    const catalogFiles = [
      {
        rel: "Videos/intro.mp4",
        name: "intro.mp4",
        size: 5000,
        mediaType: "video" as const,
        modifiedMs: 1,
      },
      {
        rel: "welcome.png",
        name: "welcome.png",
        size: 300,
        mediaType: "image" as const,
        modifiedMs: 2,
      },
    ]
    g.sendThumbs.mockClear()
    requestThumbs(catalogFiles)
    requestThumbs(catalogFiles)
    expect(g.sendThumbs).toHaveBeenCalledTimes(1)
    expect(g.sendThumbs).toHaveBeenCalledWith({
      rels: ["Videos/intro.mp4", "welcome.png"],
    })
    handlers.client!({
      type: "message",
      message: {
        type: "opResult",
        payload: {
          type: "thumbs",
          thumbs: [
            {
              rel: "welcome.png",
              modifiedMs: 2,
              dataUrl: "data:image/jpeg;base64,abc",
            },
          ],
        },
      },
    })
    expect(useCollabFilesStore.getState().thumbs).toEqual({
      "2:welcome.png": "data:image/jpeg;base64,abc",
    })
  })
})
