import { toast } from "sonner"
import { appUrl } from "@/lib/app-urls"
import { openExternalUrl } from "@/services/external-link-gateway"
import { can } from "@/stores/entitlements-store"

const PLANS_URL = appUrl("/account/billing")

/**
 * Gate an action on a plan feature. When the active license doesn't grant
 * `key`, shows an upgrade prompt linking to the LumenLive billing page and
 * returns false. `onActivated` is kept for call-site compatibility.
 */
export function requireFeature(
  key: string,
  featureName: string,
  onActivated?: () => void
): boolean {
  void onActivated
  if (can(key)) return true
  toast(`${featureName} isn't included in your plan`, {
    description: "Upgrade your LumenLive plan to use it.",
    action: {
      label: "View plans",
      onClick: () => void openExternalUrl(PLANS_URL),
    },
  })
  return false
}
