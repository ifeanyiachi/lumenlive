import type { CollabPolicy, CollabRole, DeviceRecord } from "@/types/collab"

/**
 * Pure edits to the host's device list. Each returns a new policy (or the same
 * one when nothing changed, so stores can skip a write) and never touches
 * other devices. Devices are keyed by licence machine id.
 */

/** Role a device gets the first time the host sees it. */
export const DEFAULT_DEVICE_ROLE: CollabRole = "operator"

export function findDevice(
  policy: CollabPolicy,
  deviceId: string
): DeviceRecord | undefined {
  return policy.devices.find((d) => d.deviceId === deviceId)
}

function updateDevice(
  policy: CollabPolicy,
  deviceId: string,
  patch: (device: DeviceRecord) => DeviceRecord
): CollabPolicy {
  let changed = false
  const devices = policy.devices.map((d) => {
    if (d.deviceId !== deviceId) return d
    const next = patch(d)
    if (next !== d) changed = true
    return next
  })
  return changed ? { ...policy, devices } : policy
}

/**
 * Record that a device connected: add it with defaults the first time, or
 * refresh its name / user / last-seen on later joins. Role, urgent push and
 * blocked status are the host's decisions and are never overwritten here.
 */
export function recordDeviceSeen(
  policy: CollabPolicy,
  seen: { deviceId: string; name: string; userName: string | null },
  now: number
): CollabPolicy {
  if (!findDevice(policy, seen.deviceId)) {
    const device: DeviceRecord = {
      deviceId: seen.deviceId,
      name: seen.name,
      userName: seen.userName,
      role: DEFAULT_DEVICE_ROLE,
      urgentPush: false,
      blocked: false,
      lastSeenAt: now,
    }
    return { ...policy, devices: [...policy.devices, device] }
  }
  return updateDevice(policy, seen.deviceId, (d) => ({
    ...d,
    name: seen.name,
    userName: seen.userName,
    lastSeenAt: now,
  }))
}

/** Update only when a device was last connected (e.g. as it disconnects). */
export function markDeviceSeen(
  policy: CollabPolicy,
  deviceId: string,
  now: number
): CollabPolicy {
  return updateDevice(policy, deviceId, (d) =>
    d.lastSeenAt === now ? d : { ...d, lastSeenAt: now }
  )
}

export function setDeviceRole(
  policy: CollabPolicy,
  deviceId: string,
  role: CollabRole
): CollabPolicy {
  return updateDevice(policy, deviceId, (d) =>
    d.role === role ? d : { ...d, role }
  )
}

export function setDeviceUrgentPush(
  policy: CollabPolicy,
  deviceId: string,
  urgentPush: boolean
): CollabPolicy {
  return updateDevice(policy, deviceId, (d) =>
    d.urgentPush === urgentPush ? d : { ...d, urgentPush }
  )
}

export function setDeviceBlocked(
  policy: CollabPolicy,
  deviceId: string,
  blocked: boolean
): CollabPolicy {
  return updateDevice(policy, deviceId, (d) =>
    d.blocked === blocked ? d : { ...d, blocked }
  )
}

/**
 * Drop a device's record. It becomes "new" again, so it needs approval next
 * time if the host requires that. Forgetting a blocked device unblocks it —
 * the settings UI only offers "Forget" for unblocked devices for that reason.
 */
export function forgetDevice(
  policy: CollabPolicy,
  deviceId: string
): CollabPolicy {
  if (!findDevice(policy, deviceId)) return policy
  return {
    ...policy,
    devices: policy.devices.filter((d) => d.deviceId !== deviceId),
  }
}
