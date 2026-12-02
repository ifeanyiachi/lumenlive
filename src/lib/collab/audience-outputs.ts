import type { BroadcastOutput } from "@/types/broadcast"

/**
 * Which of this machine's outputs a collaboration host takes over when the
 * machine joins its session: the audience-facing ones. A main (normal-mode)
 * display or any NDI feed would put this machine's picture where the host's
 * should be; stage (confidence) displays only face the platform, so they stay.
 * Matches the output gate installed while joined.
 */
export function isAudienceOutput(
  output: Pick<BroadcastOutput, "mode" | "outputType">
): boolean {
  return output.mode === "normal" || output.outputType === "ndi"
}

export interface AudienceOutputToTurnOff {
  id: string
  name: string
  /** Its window was actually open (on screen, or feeding NDI). */
  showing: boolean
}

/**
 * The audience outputs to switch off before joining. An output is included
 * when its window is open, or when it's still saved as enabled — e.g. one
 * waiting for its unplugged display, which would otherwise come back on mid
 * session. `showing` tells the caller which ones the volunteer should hear
 * about: switching off something that wasn't on screen needs no notice.
 */
export function audienceOutputsToTurnOff(
  outputs: readonly Pick<
    BroadcastOutput,
    "id" | "name" | "mode" | "outputType" | "enabled"
  >[],
  openWindowIds: ReadonlySet<string>
): AudienceOutputToTurnOff[] {
  return outputs
    .filter(isAudienceOutput)
    .filter((o) => o.enabled || openWindowIds.has(o.id))
    .map((o) => ({ id: o.id, name: o.name, showing: openWindowIds.has(o.id) }))
}
