import { create } from "zustand"
import { load, type Store } from "@tauri-apps/plugin-store"
import type { AlertTemplate, ActiveAlert } from "@/types/alert"
import { DEFAULT_TEMPLATES } from "@/types/alert"
import {
  broadcastOutputEvent,
  BROADCAST_EVENTS,
} from "@/services/broadcast-content-gateway"
import { resolveAlertTheme } from "@/lib/theme/resolve"
import { useBroadcastStore } from "./broadcast-store"
import { useThemesStore } from "./themes"
import { liveIntercept } from "./live-intercept"

interface AlertState {
  templates: AlertTemplate[]
  activeAlerts: ActiveAlert[]
  triggerOpen: boolean

  createTemplate: (template: AlertTemplate) => void
  updateTemplate: (id: string, updates: Partial<AlertTemplate>) => void
  deleteTemplate: (id: string) => void

  showAlert: (templateId: string, message: string) => void
  /**
   * Show an alert with a template that may not be in this machine's list —
   * a collaboration host showing a collaborator's alert. Never intercepted.
   */
  showAlertWith: (template: AlertTemplate, message: string) => void
  dismissAlert: (alertId: string) => void
  dismissAll: () => void
  setTriggerOpen: (open: boolean) => void
}

const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>()

export const useAlertStore = create<AlertState>((set, get) => ({
  templates: [...DEFAULT_TEMPLATES],
  activeAlerts: [],
  triggerOpen: false,

  createTemplate: (template) =>
    set((s) => ({ templates: [...s.templates, template] })),

  updateTemplate: (id, updates) =>
    set((s) => ({
      templates: s.templates.map((t) =>
        t.id === id ? { ...t, ...updates } : t
      ),
    })),

  deleteTemplate: (id) =>
    set((s) => ({ templates: s.templates.filter((t) => t.id !== id) })),

  showAlert: (templateId, message) => {
    const template = get().templates.find((t) => t.id === templateId)
    if (!template) return
    // Following a collaboration host: the alert is a request to it.
    if (liveIntercept()?.alert(template, message)) return
    get().showAlertWith(template, message)
  },

  showAlertWith: (template, message) => {
    const templateId = template.id
    const alert: ActiveAlert = {
      id: crypto.randomUUID(),
      templateId,
      message: message || template.name,
      startedAt: Date.now(),
      duration: template.duration,
    }

    set((s) => ({ activeAlerts: [...s.activeAlerts, alert] }))

    // A themed template ships its resolved overlay theme with the alert, so the
    // output window paints it without reading the themes store. A template from
    // a collaborator whose theme this machine lacks resolves to nothing and
    // falls back to the custom bar.
    const theme = resolveAlertTheme(
      template,
      useThemesStore.getState().allThemes()
    )
    const payload = { alert, template, theme }
    broadcastOutputEvent(
      useBroadcastStore.getState().outputs,
      BROADCAST_EVENTS.alert,
      payload
    )

    if (template.duration > 0) {
      const timer = setTimeout(() => {
        get().dismissAlert(alert.id)
      }, template.duration)
      dismissTimers.set(alert.id, timer)
    }
  },

  dismissAlert: (alertId) => {
    const timer = dismissTimers.get(alertId)
    if (timer) {
      clearTimeout(timer)
      dismissTimers.delete(alertId)
    }

    set((s) => ({
      activeAlerts: s.activeAlerts.filter((a) => a.id !== alertId),
    }))

    broadcastOutputEvent(
      useBroadcastStore.getState().outputs,
      BROADCAST_EVENTS.alertDismiss,
      { alertId }
    )
  },

  dismissAll: () => {
    for (const [id, timer] of dismissTimers) {
      clearTimeout(timer)
      dismissTimers.delete(id)
    }
    set({ activeAlerts: [] })

    broadcastOutputEvent(
      useBroadcastStore.getState().outputs,
      BROADCAST_EVENTS.alertDismissAll,
      {}
    )
  },

  setTriggerOpen: (triggerOpen) => set({ triggerOpen }),
}))

// ── Persistence via tauri-plugin-store (templates only) ──

let tauriStore: Store | null = null
let hydrationPromise: Promise<void> | null = null

async function getAlertStore(): Promise<Store> {
  if (!tauriStore) {
    tauriStore = await load("alert-templates.json", {
      autoSave: false,
      defaults: {},
    })
  }
  return tauriStore
}

export function hydrateAlertTemplates(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const store = await getAlertStore()
      const templates = (await store.get("templates")) as
        AlertTemplate[] | undefined

      if (templates && Array.isArray(templates) && templates.length > 0) {
        useAlertStore.setState({ templates })
      }

      useAlertStore.subscribe((state, prevState) => {
        if (state.templates !== prevState.templates) {
          if (saveTimer) clearTimeout(saveTimer)
          saveTimer = setTimeout(() => {
            saveTimer = null
            pendingSave = pendingSave.then(() =>
              persistAlertTemplates(useAlertStore.getState())
            )
          }, SAVE_DEBOUNCE_MS)
        }
      })
    } catch {
      console.warn(
        "[alerts] Failed to load persisted alert templates, using defaults"
      )
    }
  })()
  return hydrationPromise
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()
const SAVE_DEBOUNCE_MS = 500

async function persistAlertTemplates(state: AlertState): Promise<void> {
  try {
    const store = await getAlertStore()
    await store.set("templates", state.templates)
    await store.save()
  } catch {
    console.warn("[alerts] Failed to persist alert templates")
  }
}
