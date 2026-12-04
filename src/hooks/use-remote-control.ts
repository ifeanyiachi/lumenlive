import { useEffect } from "react"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useThemesStore } from "@/stores/themes"
import { resolveScriptureTheme } from "@/lib/theme/resolve"
import { useBibleStore } from "@/stores/bible-store"
import { findOutput } from "@/lib/broadcast/output-selectors"
import { useQueueStore } from "@/stores/queue-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useScheduleStore } from "@/stores/schedule-store"
import { useAlertStore } from "@/stores/alert-store"
import { toVerseRenderData } from "@/hooks/use-broadcast"
import type { Verse } from "@/types"

/**
 * Listens for remote control events from the Rust backend (OSC / HTTP API)
 * and dispatches them to the appropriate Zustand stores.
 *
 * Mount this hook once at the app root level.
 */
export function useRemoteControl() {
  useEffect(() => {
    let cancelled = false
    const unlisteners: UnlistenFn[] = []
    // Setup awaits each listen() in turn; one that resolves after cleanup ran
    // must be removed right away, or it stays registered for the session.
    const track = (unlisten: UnlistenFn) => {
      if (cancelled) unlisten()
      else unlisteners.push(unlisten)
    }

    async function setup() {
      // remote:next — advance queue to next verse and present it
      const u1 = await listen("remote:next", () => {
        if (cancelled) return
        const { items, activeIndex } = useQueueStore.getState()
        if (items.length === 0) return

        const currentIndex = activeIndex ?? findCurrentVerseIndex()
        const nextIndex = Math.min(
          currentIndex === null ? 0 : currentIndex + 1,
          items.length - 1
        )
        useQueueStore.getState().setActive(nextIndex)
        presentQueueItem(nextIndex)
      })
      track(u1)

      // remote:prev — go to previous verse in queue and present it
      const u2 = await listen("remote:prev", () => {
        if (cancelled) return
        const { items, activeIndex } = useQueueStore.getState()
        if (items.length === 0) return

        const currentIndex = activeIndex ?? findCurrentVerseIndex()
        const prevIndex = Math.max(
          currentIndex === null ? 0 : currentIndex - 1,
          0
        )
        useQueueStore.getState().setActive(prevIndex)
        presentQueueItem(prevIndex)
      })
      track(u2)

      // remote:theme — switch active theme by name
      const u3 = await listen<string>("remote:theme", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const name = payload?.name as string | undefined
        if (!name) return

        const themes = useThemesStore.getState().allThemes()
        const theme = themes.find(
          (t) => t.name.toLowerCase() === name.toLowerCase()
        )
        if (theme) {
          useBroadcastStore.getState().setActiveTheme(theme.id)
        }
      })
      track(u3)

      // remote:opacity — set broadcast output opacity
      const u4 = await listen<string>("remote:opacity", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const value = payload?.value as number | undefined
        if (value === undefined) return
        // Opacity is stored on the live verse rendering; for now broadcast
        // store doesn't have a dedicated opacity field — this is a placeholder
        // that can be wired when the broadcast store adds opacity support.
        void value
      })
      track(u4)

      // remote:on_air — toggle live broadcast state
      const u5 = await listen<string>("remote:on_air", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const active = payload?.active as boolean | undefined
        if (active === undefined) return
        useBroadcastStore.getState().setLive(active)
      })
      track(u5)

      // remote:show — show broadcast output
      const u6 = await listen("remote:show", () => {
        if (cancelled) return
        useBroadcastStore.getState().setLive(true)
      })
      track(u6)

      // remote:hide — hide broadcast output
      const u7 = await listen("remote:hide", () => {
        if (cancelled) return
        useBroadcastStore.getState().setLive(false)
      })
      track(u7)

      // remote:confidence — set detection confidence threshold
      const u8 = await listen<string>("remote:confidence", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const value = payload?.value as number | undefined
        if (value === undefined) return
        useSettingsStore.getState().setConfidenceThreshold(value)
      })
      track(u8)

      // remote:schedule_next — advance to next schedule item
      const u9 = await listen("remote:schedule_next", () => {
        if (cancelled) return
        useScheduleStore.getState().nextItem()
      })
      track(u9)

      // remote:schedule_prev — go to previous schedule item
      const u10 = await listen("remote:schedule_prev", () => {
        if (cancelled) return
        useScheduleStore.getState().prevItem()
      })
      track(u10)

      // remote:schedule_goto — jump to a specific schedule item by index
      const u11 = await listen<string>("remote:schedule_goto", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const index = payload?.index as number | undefined
        if (index === undefined) return
        useScheduleStore.getState().goToItem(index)
      })
      track(u11)

      // remote:alert — show alert by template name (quick-send)
      const u12 = await listen<string>("remote:alert", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const name = payload?.name as string | undefined
        if (!name) return

        const { templates, showAlert } = useAlertStore.getState()
        const template = templates.find(
          (t) => t.name.toLowerCase() === name.toLowerCase()
        )
        if (template) {
          showAlert(template.id, template.name)
        }
      })
      track(u12)

      // remote:alert_message — show alert with custom message
      const u13 = await listen<string>("remote:alert_message", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const templateName = payload?.template as string | undefined
        const message = payload?.message as string | undefined
        if (!templateName || !message) return

        const { templates, showAlert } = useAlertStore.getState()
        const template = templates.find(
          (t) => t.name.toLowerCase() === templateName.toLowerCase()
        )
        if (template) {
          showAlert(template.id, message)
        }
      })
      track(u13)

      // remote:dismiss_alert — dismiss all active alerts
      const u14 = await listen("remote:dismiss_alert", () => {
        if (cancelled) return
        useAlertStore.getState().dismissAll()
      })
      track(u14)
    }

    setup()

    // Sync status snapshot to Rust backend periodically for HTTP GET /api/v1/status
    const statusInterval = setInterval(() => {
      syncStatusSnapshot()
    }, 1000)

    return () => {
      cancelled = true
      unlisteners.forEach((fn) => fn())
      clearInterval(statusInterval)
    }
  }, [])
}

/**
 * Find the index of the currently displayed verse in the queue.
 * Returns null if the live verse doesn't match any queue item.
 */
function findCurrentVerseIndex(): number | null {
  const { liveVerse } = useBroadcastStore.getState()
  if (!liveVerse) return null

  const { items } = useQueueStore.getState()
  const index = items.findIndex(
    (item) => item.reference === liveVerse.reference
  )
  return index >= 0 ? index : null
}

/**
 * Present a queue item at the given index to the live display.
 * Mirrors the logic from QueueItemRow's handlePresent.
 */
async function presentQueueItem(index: number) {
  try {
    const { items } = useQueueStore.getState()
    const item = items[index]
    if (!item) return

    const { verse } = item

    // Fetch the full verse from the backend to ensure we have complete data
    // (AI-detected queue items may have partial verse objects)
    const fullVerse = await invoke<Verse | null>("get_verse", {
      translationId: useBibleStore.getState().activeTranslationId,
      bookNumber: verse.book_number,
      chapter: verse.chapter,
      verse: verse.verse,
    })

    const verseToPresent = fullVerse ?? verse

    const bibleState = useBibleStore.getState()
    const translation =
      bibleState.translations.find(
        (t) => t.id === bibleState.activeTranslationId
      )?.abbreviation ?? "KJV"

    bibleState.selectVerse(verseToPresent)
    useBroadcastStore
      .getState()
      .setLiveVerse(toVerseRenderData(verseToPresent, translation), "queue")
  } catch (e) {
    console.warn("[remote-control] presentQueueItem failed:", e)
  }
}

/**
 * Push current frontend state to the Rust-managed StatusSnapshot.
 */
function syncStatusSnapshot() {
  const broadcast = useBroadcastStore.getState()
  const queue = useQueueStore.getState()
  const settings = useSettingsStore.getState()
  const schedule = useScheduleStore.getState()
  const alerts = useAlertStore.getState()

  const activeTheme = resolveScriptureTheme(
    findOutput(broadcast.outputs, "main")?.themeId,
    useThemesStore.getState().allThemes()
  )

  const activeSchedule = schedule.getActiveSchedule()
  const activeItem =
    activeSchedule && schedule.activeItemIndex !== null
      ? activeSchedule.items[schedule.activeItemIndex]
      : null

  invoke("update_remote_status", {
    onAir: broadcast.isLive,
    activeTheme: activeTheme?.name ?? null,
    liveVerse: broadcast.liveVerse?.reference ?? null,
    queueLength: queue.items.length,
    confidenceThreshold: settings.confidenceThreshold,
    activeScheduleItem: activeItem?.label ?? null,
    activeAlerts: alerts.activeAlerts.map((a) => a.message),
  }).catch(() => {})
}

/**
 * Safely parse a JSON string payload from a Tauri event.
 */
function parsePayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (typeof raw === "object" && raw !== null) {
    return raw as Record<string, unknown>
  }
  return null
}
