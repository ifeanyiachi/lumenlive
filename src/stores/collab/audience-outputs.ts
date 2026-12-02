import * as collab from "@/lib/collab"
import {
  closeBroadcastWindow,
  isBroadcastWindowOpen,
} from "@/services/broadcast-window-gateway"
import { stopNdi } from "@/services/ndi-gateway"

import { useBroadcastStore } from "../broadcast-store"

/**
 * Before joining a session, switch off this machine's main and NDI outputs:
 * the host drives the audience screens from then on. Reads which windows are
 * really open rather than trusting the saved `enabled` flag, which is only
 * kept in step while the Outputs panel is on screen (the default Program
 * output starts saved as enabled). Stage displays are left on.
 *
 * Returns the names of the outputs that were actually showing, so the
 * volunteer can be told; an empty list means nothing visible changed.
 */
export async function turnOffAudienceOutputs(): Promise<string[]> {
  const { outputs } = useBroadcastStore.getState()
  const candidates = outputs.filter(collab.isAudienceOutput)
  const open = await Promise.all(
    candidates.map((o) => isBroadcastWindowOpen(o.id).catch(() => false))
  )
  const openIds = new Set(candidates.filter((_, i) => open[i]).map((o) => o.id))

  const toTurnOff = collab.audienceOutputsToTurnOff(outputs, openIds)
  for (const o of toTurnOff) {
    // NDI first: closing the window only hides it while NDI still reads from
    // it. Both commands are no-ops when nothing is running.
    await stopNdi(o.id).catch(() => {})
    await closeBroadcastWindow(o.id).catch(() => {})
    useBroadcastStore
      .getState()
      .updateOutput(o.id, { enabled: false, awaitingDisplay: false })
  }
  return toTurnOff.filter((o) => o.showing).map((o) => o.name)
}
