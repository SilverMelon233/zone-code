import type { PromptProject, PromptServer } from "@/new-session/project/selector"

export type LocationEntry =
  | { readonly id: string; readonly type: "project"; readonly project: PromptProject }
  | { readonly id: string; readonly type: "add" }
  | { readonly id: string; readonly type: "other" }
  | { readonly id: string; readonly type: "server"; readonly server: PromptServer }

/** A step to return to, with the row that was active on it. */
export type LocationHistoryItem =
  | { readonly type: "projects"; readonly query: string; readonly active: string | undefined }
  | { readonly type: "others"; readonly query: string; readonly active: string | undefined }

export type LocationDialogState =
  | { readonly type: "projects"; readonly query: string; readonly history: readonly LocationHistoryItem[] }
  | { readonly type: "others"; readonly query: string; readonly history: readonly LocationHistoryItem[] }
  | { readonly type: "servers"; readonly query: string; readonly history: readonly LocationHistoryItem[] }

export type LocationDialogEvent =
  | { readonly type: "query.changed"; readonly query: string }
  /** `active` is the row active on the current step, restored when the user steps back to it. */
  | {
      readonly type: "chosen"
      readonly entry: LocationEntry
      readonly active: string | undefined
      readonly choosesServer: boolean
    }
  | { readonly type: "back" }
  | {
      readonly type: "key.down"
      readonly key: string
      readonly direction: "ltr" | "rtl"
      readonly atStart: boolean
      readonly atEnd: boolean
      readonly active: LocationEntry | undefined
      readonly choosesServer: boolean
    }

export type LocationDialogEffect =
  | { readonly type: "focus"; readonly active: string | undefined }
  | { readonly type: "project.add"; readonly server?: string }
  | { readonly type: "project.select"; readonly project: PromptProject }

export type LocationDialogTransition = {
  readonly state: LocationDialogState
  readonly effects: readonly LocationDialogEffect[]
  /** The key belongs to the dialog: prevent its default, and stop it too when `stop` is set. */
  readonly handled: boolean
  readonly stop: boolean
}

export function createLocationDialogState(): LocationDialogState {
  return { type: "projects", query: "", history: [] }
}

export function transitionLocationDialog(
  state: LocationDialogState,
  event: LocationDialogEvent,
): LocationDialogTransition {
  if (event.type === "query.changed")
    return event.query === state.query ? same(state) : to({ ...state, query: event.query })

  if (event.type === "chosen") return choose(state, event)

  if (event.type === "back") return back(state)

  return key(state, event)
}

function choose(
  state: LocationDialogState,
  event: Extract<LocationDialogEvent, { type: "chosen" }>,
): LocationDialogTransition {
  const entry = event.entry

  if (entry.type === "add" && !event.choosesServer) return to(state, [{ type: "project.add" }])

  // Picking a server again from the server step keeps its search and the way back.
  if (entry.type === "add")
    return state.type === "servers" ? same(state) : enter(state, event.active, { type: "servers", query: "" })

  if (entry.type === "other")
    return state.type === "projects" ? enter(state, "other", { type: "others", query: "" }) : same(state)

  if (entry.type === "server") return to(state, [{ type: "project.add", server: entry.server.key }])

  return to(state, [{ type: "project.select", project: entry.project }])
}

function back(state: LocationDialogState): LocationDialogTransition {
  const top = state.history.at(-1)

  if (!top) return same(state)
  const { active, ...previous } = top

  return to({ ...previous, history: state.history.slice(0, -1) }, [{ type: "focus", active }])
}

function key(state: LocationDialogState, event: Extract<LocationDialogEvent, { type: "key.down" }>) {
  const forward = event.direction === "rtl" ? "ArrowLeft" : "ArrowRight"
  const backward = event.direction === "rtl" ? "ArrowRight" : "ArrowLeft"
  const active = event.active

  if (event.key === forward && event.atEnd && active?.type === "add" && event.choosesServer)
    return handled(choose(state, { type: "chosen", entry: active, active: active.id, choosesServer: true }), false)

  if (event.key === forward && event.atEnd && active?.type === "other" && state.type === "projects")
    return handled(choose(state, { type: "chosen", entry: active, active: active.id, choosesServer: false }), false)

  if (state.type === "projects") return same(state)

  if (
    (event.key === backward && event.atStart) ||
    (event.key === "Backspace" && !state.query) ||
    event.key === "Escape"
  )
    return handled(back(state), true)

  return same(state)
}

export function locationDialogView(state: LocationDialogState) {
  switch (state.type) {
    case "projects":
      return {
        titleKey: undefined,
        placeholderKey: "session.new.project.search",
        ownsEscape: false,
        otherGroupHeader: !!state.query.trim(),
      } as const
    case "others":
      return {
        titleKey: undefined,
        placeholderKey: "session.new.project.other.search",
        ownsEscape: true,
        otherGroupHeader: false,
      } as const
    case "servers":
      return {
        titleKey: undefined,
        placeholderKey: "session.new.location.servers.search",
        ownsEscape: true,
        otherGroupHeader: false,
      } as const
  }
}

export function projectEntryID(project: PromptProject) {
  return `project:${project.server?.key ?? ""}:${project.worktree}`
}

function enter(
  state: Exclude<LocationDialogState, { type: "servers" }>,
  active: string | undefined,
  next: { type: "others" | "servers"; query: string },
): LocationDialogTransition {
  const { history, ...previous } = state

  return to({ ...next, history: [...history, { ...previous, active }] }, [{ type: "focus", active: undefined }])
}

function to(state: LocationDialogState, effects: readonly LocationDialogEffect[] = []): LocationDialogTransition {
  return { state, effects, handled: false, stop: false }
}

function same(state: LocationDialogState): LocationDialogTransition {
  return { state, effects: [], handled: false, stop: false }
}

function handled(transition: LocationDialogTransition, stop: boolean): LocationDialogTransition {
  return { ...transition, handled: true, stop }
}
