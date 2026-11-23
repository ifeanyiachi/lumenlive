/**
 * Plan entitlements. Features and limits come from the LumenBO-signed license
 * token (verified offline by the Rust `lumenlive-licensing` crate); LumenBO's
 * tiers are the source of truth. With no valid license the app falls back to
 * {@link FREE_ENTITLEMENT}, which mirrors LumenBO's Free tier.
 */
export type PlanTier = string

/** Numeric entitlement caps. `-1` = unlimited. Mirrors LumenBO `PlanLimits`. */
export interface Limits {
  maxDevices: number
  /** No longer a LumenBO plan limit; always unlimited (`-1`). */
  maxTranslations: number
  maxTranscriptionMinutes: number
}

/** A resolved entitlement the gates read from. */
export interface Entitlement {
  tier: PlanTier
  features: string[]
  limits: Limits
  /** Real access deadline (unix secs); `null` for Free / perpetual. */
  trialEnd: number | null
}

/** Mirrors LumenBO's Free tier: what works without a paid or trial license. */
export const FREE_FEATURES = [
  "bible_search",
  "cross_references",
  "single_output",
  "direct_detection",
  "reading_mode",
  "verse_queue",
  "multi_translation",
  "schedule",
] as const

export const FREE_LIMITS: Limits = {
  maxDevices: 1,
  maxTranslations: -1,
  maxTranscriptionMinutes: 0,
}

/** The fallback entitlement applied whenever no valid license is present. */
export const FREE_ENTITLEMENT: Entitlement = {
  tier: "free",
  features: [...FREE_FEATURES],
  limits: { ...FREE_LIMITS },
  trialEnd: null,
}

/** Build the entitlement a verified license grants. */
export function fromClaims(claims: {
  tier: PlanTier
  features: string[]
  limits: Partial<Limits>
  trialEnd: number | null
}): Entitlement {
  return {
    tier: claims.tier,
    features: [...claims.features],
    limits: { ...FREE_LIMITS, ...claims.limits },
    trialEnd: claims.trialEnd ?? null,
  }
}

/** Whether the entitlement grants feature `key`. */
export function can(entitlement: Entitlement, key: string): boolean {
  return entitlement.features.includes(key)
}

/** Human plan name for the Account badge, e.g. "Pro" or "Pro (trial)". */
export function planLabel(entitlement: Entitlement): string {
  const name = entitlement.tier
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ")
  const label = name || "Free"
  return entitlement.trialEnd != null ? `${label} (trial)` : label
}

/** The numeric cap for `key`. `-1` means unlimited (see {@link isUnlimited}). */
export function limit(entitlement: Entitlement, key: keyof Limits): number {
  return entitlement.limits[key] ?? FREE_LIMITS[key]
}

/** A `-1` cap means "no limit". */
export function isUnlimited(value: number): boolean {
  return value < 0
}

/**
 * Whether a value is within a cap. Unlimited (`-1`) is always within; otherwise
 * `count <= cap`. Used by callers enforcing device/translation counts.
 */
export function withinLimit(cap: number, count: number): boolean {
  return isUnlimited(cap) || count <= cap
}

/** How much of a trial/subscription window is left, for the Account countdown. */
export interface TrialRemaining {
  expired: boolean
  totalMs: number
  days: number
  hours: number
}

/**
 * Time remaining until `trialEndSecs` (a unix-seconds deadline), split into
 * whole days + hours. Past the deadline it reports `expired` with zeroed parts.
 */
export function trialRemaining(
  trialEndSecs: number,
  nowMs: number = Date.now()
): TrialRemaining {
  const totalMs = trialEndSecs * 1000 - nowMs
  if (totalMs <= 0) {
    return { expired: true, totalMs: 0, days: 0, hours: 0 }
  }
  const hoursTotal = Math.floor(totalMs / (60 * 60 * 1000))
  return {
    expired: false,
    totalMs,
    days: Math.floor(hoursTotal / 24),
    hours: hoursTotal % 24,
  }
}
