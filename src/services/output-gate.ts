/**
 * A single veto point for starting audience outputs, checked by the output
 * gateways (`broadcast-window-gateway`, `ndi-gateway`) before they call Rust.
 *
 * Collaboration uses it: while this machine has joined someone else's
 * session, only the host may drive the main / NDI outputs, so starting one
 * here is refused with a readable reason. Stage (confidence) outputs stay
 * allowed. The rule itself is installed from the store layer with
 * {@link setOutputGate}; this module only holds it, so services never import
 * stores.
 */

export type OutputKind = "display" | "ndi"
export type OutputMode = "normal" | "stage"

/** Returns a user-facing reason to refuse, or null to allow. */
export type OutputGate = (kind: OutputKind, mode: OutputMode) => string | null

export class OutputBlockedError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "OutputBlockedError"
  }
}

let gate: OutputGate | null = null

/** Install (or with `null`, remove) the gate. Returns a disposer. */
export function setOutputGate(next: OutputGate | null): () => void {
  gate = next
  return () => {
    if (gate === next) gate = null
  }
}

/**
 * A rejected promise when the gate refuses, else null. Rejecting (rather than
 * throwing) keeps callers that only `.catch` the gateway promise working.
 */
export function checkOutputGate(
  kind: OutputKind,
  mode: OutputMode
): Promise<never> | null {
  const reason = gate?.(kind, mode) ?? null
  return reason === null ? null : Promise.reject(new OutputBlockedError(reason))
}
