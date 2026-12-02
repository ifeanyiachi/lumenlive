import type { DeviceRecord } from "@/types/collab"

import { JOIN_CODE_LENGTH } from "./policy"

/**
 * Settings → Collaboration screen logic: which of the three screens to show,
 * and the small text/ordering rules those screens share. Kept pure so the
 * component only renders.
 */

/** "start" asks whether to host or join; the others are those two flows. */
export type CollabView = "start" | "host" | "join"

/**
 * The screen to show. Hosting or an active joined session always wins over
 * what the user last picked: a machine can't host and join at once, so the
 * live state decides, and the start screen only appears while idle.
 */
export function collabView(state: {
  hosting: boolean
  clientActive: boolean
  choice: Exclude<CollabView, "start"> | null
}): CollabView {
  if (state.hosting) return "host"
  if (state.clientActive) return "join"
  return state.choice ?? "start"
}

/** "482913" → "482 913", the way the code is read aloud. */
export function formatJoinCode(code: string): string {
  const half = Math.ceil(code.length / 2)
  return code.length > 3 ? `${code.slice(0, half)} ${code.slice(half)}` : code
}

/**
 * What a typed or pasted join code becomes: digits only, at most
 * `JOIN_CODE_LENGTH`. Pasting "482 913" or "482-913" both give "482913".
 */
export function joinCodeInput(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, JOIN_CODE_LENGTH)
}

/**
 * Device ids in the order the People list shows them: connected devices
 * first, then the rest, with blocked devices last. Stable within each group,
 * so the list doesn't shuffle as unrelated devices change.
 */
export function orderDevicesForList(
  devices: readonly DeviceRecord[],
  connected: ReadonlySet<string>
): string[] {
  const rank = (d: DeviceRecord) =>
    d.blocked ? 2 : connected.has(d.deviceId) ? 0 : 1
  return devices
    .map((d, i) => ({ id: d.deviceId, rank: rank(d), i }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((d) => d.id)
}

/** Up to two initials for a device's avatar, from the user or device name. */
export function deviceInitials(name: string, userName: string | null): string {
  const source = (userName?.trim() || name.trim() || "?").split(/\s+/)
  return source
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("")
}
