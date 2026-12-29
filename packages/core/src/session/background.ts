export * as SessionBackground from "./background.js"

import type { Kind, Status } from "@zonecode/schema/job"
import { ShellPersistent } from "@zonecode/schema/shell-persistent"
import { Effect } from "effect"
import type { Job } from "../job.js"
import type { OutstandingItem } from "../job/recovery.js"
import { SessionSchema } from "./schema.js"

export type { OutstandingItem }

type ListFilter = {
  readonly sessionID?: SessionSchema.ID
  readonly kind?: Kind
  readonly status?: Status
}

/** Background jobs still running for a Session. */
export const outstanding = Effect.fnUntraced(function* (
  jobs: Pick<Job.Interface, "runningBackground">,
  sessionID: SessionSchema.ID,
) {
  const owned = (yield* jobs.runningBackground).filter((recovery) => recovery.sessionID === sessionID)
  const items: OutstandingItem[] = owned.map((recovery) => {
    if (recovery.kind === "shell")
      return {
        kind: "shell" as const,
        sessionID: recovery.sessionID,
        shellID: recovery.shellID,
        command: recovery.command,
      }
    if (recovery.kind === "image")
      return { kind: "image" as const, sessionID: recovery.sessionID, path: recovery.path, model: recovery.model }
    return { kind: "video" as const, sessionID: recovery.sessionID, path: recovery.path }
  })
  return items
})

type BlockingItem = { readonly kind: "job"; readonly id?: string; readonly recovery: Job.Recovery }

type BlockingDeps = {
  readonly jobs: Pick<Job.Interface, "unacknowledgedBackground">
}

/**
 * Unfinished non-persistent background jobs owned by a Session, in the order of their notification.
 * Persistent shell jobs are skipped.
 */
export const blocking = Effect.fnUntraced(function* (sessionID: SessionSchema.ID, deps: BlockingDeps) {
  const owned = yield* Effect.filter(
    yield* deps.jobs.unacknowledgedBackground,
    ({ recovery }) =>
      recovery.sessionID === sessionID &&
      !(recovery.kind === "shell" && ShellPersistent.isMarked(recovery)),
  )
  return owned.map(({ id, recovery }): BlockingItem => ({ kind: "job" as const, id, recovery }))
})

/** Active and unconsumed background jobs matching the requested Session, kind, and status. */
export const list = Effect.fn("SessionBackground.list")(function* (
  jobs: Pick<Job.Interface, "backgroundJobs">,
  filter: ListFilter = {},
) {
  const items = (yield* jobs.backgroundJobs).filter(
    (item) =>
      (filter.sessionID === undefined || item.sessionID === filter.sessionID) &&
      (filter.kind === undefined || item.kind === filter.kind) &&
      (filter.status === undefined || item.status === filter.status),
  )
  return items
})
