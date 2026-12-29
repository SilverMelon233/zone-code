import type { Accessor } from "solid-js"
import type { SessionUserActions } from "@zonecode/session-ui/actions"

type PendingActions = NonNullable<SessionUserActions["pending"]>

/** The timeline's own session, which a kept timeline holds while another session is routed. */
export type TimelineActionsView = {
  sessionID: Accessor<string | undefined>
}

/** Pending input actions, for any session. */
export type TimelinePendingActions = Omit<PendingActions, "status"> & {
  status: (sessionID: string, messageID: string) => ReturnType<PendingActions["status"]>
}

/** A timeline's message actions. */
export function createTimelineActions(
  view: TimelineActionsView,
  actions: Required<Pick<SessionUserActions, "revert" | "fork" | "chooseModel" | "openAttachment">> & {
    pending: TimelinePendingActions
  },
): SessionUserActions {
  const pending: PendingActions = {
    status: (messageID) => {
      const id = view.sessionID()

      return id ? actions.pending.status(id, messageID) : undefined
    },
    queue: actions.pending.queue,
    remove: actions.pending.remove,
  }

  return {
    get revert() {
      return actions.revert
    },
    get fork() {
      return actions.fork
    },
    get pending() {
      return pending
    },
    get chooseModel() {
      return actions.chooseModel
    },
    openAttachment: actions.openAttachment,
  }
}
