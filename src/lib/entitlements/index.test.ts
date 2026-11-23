import { describe, it, expect } from "vitest"
import {
  can,
  limit,
  isUnlimited,
  withinLimit,
  trialRemaining,
  planLabel,
  fromClaims,
  FREE_ENTITLEMENT,
  FREE_FEATURES,
  type Entitlement,
} from "./index"

const PRO: Entitlement = {
  tier: "pro",
  features: [...FREE_FEATURES, "ndi_output", "lexicon", "remote_control"],
  limits: { maxDevices: 5, maxTranslations: -1, maxTranscriptionMinutes: 60 },
  trialEnd: 1_800_000_000,
}

const ADMIN_OWNED: Entitlement = {
  tier: "admin-owned",
  features: [...FREE_FEATURES, "cloud_stt"],
  limits: { maxDevices: 5, maxTranslations: -1, maxTranscriptionMinutes: -1 },
  trialEnd: null,
}

describe("can", () => {
  it("grants Free-tier features without a license", () => {
    expect(can(FREE_ENTITLEMENT, "bible_search")).toBe(true)
    expect(can(FREE_ENTITLEMENT, "direct_detection")).toBe(true)
    expect(can(FREE_ENTITLEMENT, "multi_translation")).toBe(true)
  })

  it("denies paid features without a license", () => {
    for (const key of [
      "cloud_stt",
      "offline_stt",
      "ndi_output",
      "lexicon",
      "theme_designer",
      "semantic_detection",
      "detection_actions",
      "context_search",
      "media_images",
      "media_video_audio",
      "full_slides",
    ]) {
      expect(can(FREE_ENTITLEMENT, key)).toBe(false)
    }
  })

  it("grants exactly the features the license lists", () => {
    expect(can(PRO, "ndi_output")).toBe(true)
    expect(can(PRO, "remote_control")).toBe(true)
    expect(can(PRO, "bible_search")).toBe(true)
    expect(can(PRO, "offline_stt")).toBe(false)
    expect(can(ADMIN_OWNED, "cloud_stt")).toBe(true)
  })

  it("denies unknown keys", () => {
    expect(can(PRO, "totally_made_up")).toBe(false)
  })
})

describe("fromClaims", () => {
  it("builds the entitlement from verified license claims", () => {
    const ent = fromClaims({
      tier: "starter",
      features: ["bible_search", "cloud_stt"],
      limits: { maxDevices: 2, maxTranscriptionMinutes: 60 },
      trialEnd: 1_800_000_000,
    })
    expect(ent).toEqual({
      tier: "starter",
      features: ["bible_search", "cloud_stt"],
      limits: {
        maxDevices: 2,
        maxTranslations: -1,
        maxTranscriptionMinutes: 60,
      },
      trialEnd: 1_800_000_000,
    })
  })
})

describe("limit / unlimited", () => {
  it("reads numeric caps from the entitlement", () => {
    expect(limit(FREE_ENTITLEMENT, "maxDevices")).toBe(1)
    expect(limit(FREE_ENTITLEMENT, "maxTranslations")).toBe(-1)
    expect(limit(PRO, "maxDevices")).toBe(5)
  })

  it("treats -1 as unlimited", () => {
    expect(isUnlimited(-1)).toBe(true)
    expect(isUnlimited(0)).toBe(false)
    expect(isUnlimited(2)).toBe(false)
    expect(limit(PRO, "maxTranslations")).toBe(-1)
  })

  it("enforces counts against caps", () => {
    expect(withinLimit(2, 2)).toBe(true)
    expect(withinLimit(2, 3)).toBe(false)
    expect(withinLimit(-1, 9999)).toBe(true) // unlimited
  })
})

describe("planLabel", () => {
  const mk = (
    tier: Entitlement["tier"],
    trialEnd: number | null
  ): Entitlement => ({
    tier,
    features: [],
    limits: { maxDevices: 1, maxTranslations: 1, maxTranscriptionMinutes: 60 },
    trialEnd,
  })

  it("labels Free as Free", () => {
    expect(planLabel(FREE_ENTITLEMENT)).toBe("Free")
  })

  it("labels paid tiers by name", () => {
    expect(planLabel(mk("starter", null))).toBe("Starter")
    expect(planLabel(mk("pro", null))).toBe("Pro")
    expect(planLabel(mk("admin-owned", null))).toBe("Admin Owned")
  })

  it("marks trials", () => {
    expect(planLabel(mk("pro", 1_800_000_000))).toBe("Pro (trial)")
  })
})

describe("trialRemaining", () => {
  const now = 1_700_000_000_000 // fixed "now" in ms

  it("reports days + hours left before the deadline", () => {
    const end = now / 1000 + (2 * 24 + 5) * 3600 // 2d 5h ahead
    const r = trialRemaining(end, now)
    expect(r.expired).toBe(false)
    expect(r.days).toBe(2)
    expect(r.hours).toBe(5)
  })

  it("reports expired once the deadline has passed", () => {
    const end = now / 1000 - 3600 // an hour ago
    const r = trialRemaining(end, now)
    expect(r.expired).toBe(true)
    expect(r.days).toBe(0)
    expect(r.hours).toBe(0)
  })
})

describe("FREE_ENTITLEMENT", () => {
  it("mirrors LumenBO's Free tier without platform minutes", () => {
    expect(FREE_ENTITLEMENT.features).toHaveLength(8)
    expect(FREE_ENTITLEMENT.tier).toBe("free")
    expect(FREE_ENTITLEMENT.trialEnd).toBeNull()
    expect(FREE_ENTITLEMENT.limits.maxTranscriptionMinutes).toBe(0)
  })
})
