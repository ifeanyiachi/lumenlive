import { useEffect } from "react"
import { liveFeatureLabel } from "@/lib/broadcast/live-gate"
import { setTakeBlockedHandler } from "@/stores/broadcast/take-blocked"
import { requireFeature } from "@/components/entitlements/require-feature"

/**
 * Shows the upgrade prompt whenever the broadcast store refuses to take content
 * live because the current plan lacks the feature. Mounted once in `App.tsx`.
 */
export function useTakeBlockedPrompt() {
  useEffect(
    () =>
      setTakeBlockedHandler((featureKey) => {
        requireFeature(featureKey, liveFeatureLabel(featureKey))
      }),
    []
  )
}
