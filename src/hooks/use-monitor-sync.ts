import { useEffect, useRef } from "react"
import { useBroadcastStore } from "@/stores"

/**
 * Run `onSync` each time the operator presses Sync (a bump of the store's
 * `monitorSyncNonce`). Skips the value present at mount, so a monitor that
 * mounts after an earlier sync doesn't snap on arrival. `onSync` is read from a
 * ref so callers can pass an inline closure without re-binding the effect.
 */
export function useMonitorSync(onSync: () => void): void {
  const nonce = useBroadcastStore((s) => s.monitorSyncNonce)
  const seenRef = useRef(nonce)
  const onSyncRef = useRef(onSync)
  useEffect(() => {
    onSyncRef.current = onSync
  })
  useEffect(() => {
    if (nonce === seenRef.current) return
    seenRef.current = nonce
    onSyncRef.current()
  }, [nonce])
}
