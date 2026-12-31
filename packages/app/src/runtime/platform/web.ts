import { createBrowserDraftStore } from "@/runtime/persistence/drafts"
import { basePath } from "./base-path"
import type { Platform } from "./platform"

const SETTINGS_WINDOW_NAME = "zonecode-settings"

type AndroidShell = {
  setServer?(url: string, password: string): void
  notificationsActive?(): boolean
  notify?(title: string, body: string, tag: string, sessionID: string): void
  dismissNotification?(tag: string): void
}

function androidShell(): AndroidShell | undefined {
  if (typeof window === "undefined") return
  const shell = (window as unknown as { ZoneCodeShell?: AndroidShell }).ZoneCodeShell
  return shell && typeof shell === "object" ? shell : undefined
}

export function createWebPlatform(version: string) {
  const platform: Platform = {
    platform: "web",
    settingsWindow: typeof window !== "undefined" && window.name === SETTINGS_WINDOW_NAME,
    openSettingsWindow(url) {
      const popup = window.open(url, SETTINGS_WINDOW_NAME, "popup,width=980,height=720")

      if (!popup) return false
      popup.focus()

      return true
    },
    draftStore: createBrowserDraftStore(),
    version,
    openExternal(value) {
      if (!URL.canParse(value)) return
      const url = new URL(value)

      if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return
      window.open(url.href, "_blank", "noopener,noreferrer")
    },
    restart: async () => window.location.reload(),
    async notify(title, description, onClick, options) {
      const shell = androidShell()
      if (shell?.notify) {
        // The Android foreground service watches the event stream itself; once it is connected it owns
        // session notifications, so only fall back to a local notification for other callers.
        if (shell.notificationsActive?.()) return
        shell.notify(title, description ?? "", options?.tag ?? "", "")
        return
      }

      if (!("Notification" in window)) return

      const permission =
        Notification.permission === "default"
          ? await Notification.requestPermission().catch(() => "denied")
          : Notification.permission

      if (permission !== "granted") return

      if (document.visibilityState === "visible" && document.hasFocus()) return

      const notification = new Notification(title, {
        body: description ?? "",
        icon: "https://zonecode.ai/favicon-96x96-v3.png",
      })

      notification.onclick = () => {
        window.focus()
        onClick?.()
        notification.close()
      }
    },
    dismissNotification(tag) {
      const shell = androidShell()
      if (shell?.dismissNotification) shell.dismissNotification(tag)
    },
  }

  return {
    platform,
    currentServerUrl: getCurrentServerUrl(),
  }
}

function getCurrentServerUrl() {
  if (import.meta.env.VITE_ZONECODE_SERVER_MODE === "none") return undefined

  if (import.meta.env.DEV) {
    const loopback =
      location.hostname === "localhost" || location.hostname === "[::1]" || location.hostname.startsWith("127.")

    const host = import.meta.env.VITE_ZONECODE_SERVER_HOST ?? (loopback ? location.hostname : "localhost")

    return `http://${host}:${import.meta.env.VITE_ZONECODE_SERVER_PORT ?? "4096"}`
  }

  // A build under a base path reaches the server through the same prefix.
  return location.origin + basePath
}
