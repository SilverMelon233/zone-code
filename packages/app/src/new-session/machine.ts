import type { Session } from "@zonecode/schema/session"

// Creating a Session is one small request. The prompt is sent only after it, so a create that lands later is empty.
export const NEW_SESSION_CREATE_TIMEOUT_MS = 30_000

export type NewSessionWorkspace = { readonly type: "existing"; readonly directory: string }

// While an attempt is active its draft is shown as a pending session tab.
export type NewSessionStartState =
  | { readonly type: "idle"; readonly attempt: number }
  | {
      readonly type: "session"
      readonly attempt: number
      readonly sessionID: Session.ID
      readonly directory: string
    }
  // Keeps the directory for the pending tab, which stays mounted until the promotion settles.
  | { readonly type: "started"; readonly attempt: number; readonly directory: string }
  | { readonly type: "disposed" }

type ActiveState = Extract<NewSessionStartState, { type: "session" }>

export type NewSessionStartEvent =
  | {
      readonly type: "start"
      readonly sessionID: Session.ID
      readonly workspace: NewSessionWorkspace
    }
  | { readonly type: "session.created"; readonly attempt: number }
  | { readonly type: "session.failed"; readonly attempt: number; readonly message: string }
  | { readonly type: "timed-out"; readonly attempt: number; readonly phase: ActiveState["type"] }
  | { readonly type: "dispose" }

type ToastTitle = "prompt.toast.sessionCreateFailed.title"

export type NewSessionStartEffect =
  // Each phase's request carries the phase's time limit.
  | {
      readonly type: "session.create"
      readonly attempt: number
      readonly sessionID: Session.ID
      readonly directory: string
      readonly timeoutMs: number
    }
  | {
      readonly type: "session.promote"
      readonly attempt: number
      readonly sessionID: Session.ID
      readonly directory: string
    }
  | { readonly type: "toast"; readonly attempt: number; readonly title: ToastTitle; readonly message: string }
  | { readonly type: "toast.timed-out"; readonly attempt: number; readonly title: ToastTitle }
  // Ends the attempt and restores the draft tab.
  | { readonly type: "tab.rollback"; readonly attempt: number }
  // Ends the attempt without touching the tabs, which are being removed.
  | { readonly type: "attempt.abort"; readonly attempt: number }

export type NewSessionStartTransition = {
  readonly state: NewSessionStartState
  readonly effects: readonly NewSessionStartEffect[]
}

const TITLES = {
  session: "prompt.toast.sessionCreateFailed.title",
} satisfies Record<ActiveState["type"], ToastTitle>

export function createNewSessionStartState(): NewSessionStartState {
  return { type: "idle", attempt: 0 }
}

export function transitionNewSessionStart(
  state: NewSessionStartState,
  event: NewSessionStartEvent,
): NewSessionStartTransition {
  if (state.type === "disposed") return unchanged(state)

  if (event.type === "dispose")
    return changed(
      { type: "disposed" },
      isNewSessionStartActive(state) ? [{ type: "attempt.abort", attempt: state.attempt }] : [],
    )

  if (event.type === "start") return start(state, event)

  if (!isNewSessionStartActive(state) || event.attempt !== state.attempt) return unchanged(state)

  // A phase's timer only ends that phase; a later phase of the same attempt has its own.
  if (event.type === "timed-out") {
    if (event.phase !== state.type) return unchanged(state)

    return rollback(state, { type: "toast.timed-out", attempt: state.attempt, title: TITLES[state.type] })
  }

  if (state.type === "session" && event.type === "session.created") {
    return changed({ type: "started", attempt: state.attempt, directory: state.directory }, [
      { type: "session.promote", attempt: state.attempt, sessionID: state.sessionID, directory: state.directory },
    ])
  }

  if (state.type === "session" && event.type === "session.failed") return rollback(state, toast(state, event.message))

  return unchanged(state)
}

export type NewSessionStartView = {
  // The pending session screen's status line.
  readonly status: "session.new.starting"
  // Where the Session will run.
  readonly directory: string | undefined
}

export function viewNewSessionStart(state: NewSessionStartState): NewSessionStartView {
  return {
    status: "session.new.starting",
    directory: isNewSessionStartActive(state) || state.type === "started" ? state.directory : undefined,
  }
}

/** Whether an attempt is running and its effects still apply. */
export function isNewSessionStartActive(state: NewSessionStartState): state is ActiveState {
  return state.type === "session"
}

function start(
  state: NewSessionStartState,
  event: Extract<NewSessionStartEvent, { type: "start" }>,
): NewSessionStartTransition {
  if (state.type !== "idle") return unchanged(state)
  const attempt = state.attempt + 1

  return changed(
    { type: "session", attempt, sessionID: event.sessionID, directory: event.workspace.directory },
    [
      {
        type: "session.create",
        attempt,
        sessionID: event.sessionID,
        directory: event.workspace.directory,
        timeoutMs: NEW_SESSION_CREATE_TIMEOUT_MS,
      },
    ],
  )
}

function toast(state: ActiveState, message: string): NewSessionStartEffect {
  return { type: "toast", attempt: state.attempt, title: TITLES[state.type], message }
}

function rollback(state: ActiveState, toast?: NewSessionStartEffect): NewSessionStartTransition {
  return changed({ type: "idle", attempt: state.attempt }, [...(toast ? [toast] : []), { type: "tab.rollback", attempt: state.attempt }])
}

function changed(
  state: NewSessionStartState,
  effects: readonly NewSessionStartEffect[] = [],
): NewSessionStartTransition {
  return { state, effects }
}

function unchanged(state: NewSessionStartState): NewSessionStartTransition {
  return { state, effects: [] }
}
