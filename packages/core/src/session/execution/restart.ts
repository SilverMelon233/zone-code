export * as SessionRestart from "./restart.js"

import { Cause, Context, Effect, Layer, Option, Schema } from "effect"
import { sql } from "drizzle-orm"
import { makeGlobalNode } from "@zonecode/util/effect/app-node"
import { ID } from "@zonecode/schema/shell"
import { Agent } from "../../agent.js"
import { BlobStore } from "../../blob-store.js"
import { Bus } from "../../bus.js"
import { Database } from "../../database/database.js"
import { Environments } from "../../environments.js"
import { Environment } from "../../environment/index.js"
import { FileAccess } from "../../file-access.js"
import { Instance } from "../../instance/service.js"
import { Job } from "../../job.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { Shell } from "../../shell.js"
import { ImageGenerateTool } from "../../tool/plugin/image-generate.js"
import { ShellTool } from "../../tool/plugin/shell.js"
import { VideoGenerateTool } from "../../tool/plugin/video-generate.js"
import { VideoGeneration } from "../../video-generation.js"
import { SessionDoorbell } from "../doorbell.js"
import { SessionEvent } from "../event.js"
import { SessionExecution } from "../execution.js"
import { SessionInbox } from "../inbox.js"
import { SessionSchema } from "../schema.js"
import { SessionStore } from "../store.js"
import { ShellResult } from "../../shell/result.js"
import { SessionSynthetic } from "../synthetic.js"

const CONTINUE_AFTER_SERVER_RESTART =
  "The server restarted while you were working. Continue from where you left off without repeating completed work."

const RESUME_EXHAUSTED = {
  type: "aborted",
  message: "Execution was interrupted repeatedly and will not be resumed automatically.",
} as const

export interface Options {
  /**
   * Times a single turn may be resumed before it is terminalized instead.
   * The counter is durable and only a terminal event resets it, so a turn
   * that keeps dying cannot crash-loop across restarts. Turns that complete
   * never accumulate: the budget is per-turn, not per-session.
   */
  readonly maxAttempts?: number
}

const DEFAULT_MAX_ATTEMPTS = 10

type Notices = Pick<Session.Interface, "synthetic">

/** The data an execute call saves: the run its snapshot and remote work are keyed by. */
export interface Interface {
  /**
   * Resumes Sessions whose execution claim was never released — turns orphaned
   * by a process that died without teardown, or interrupted by a graceful
   * shutdown (which preserves the claim on purpose). The claim is never
   * cleared here: only a terminal event releases it, so a death anywhere in
   * the resume path leaves the same orphaned claim for the next boot.
   */
  readonly resumeSuspendedSessions: Effect.Effect<void>
}

/**
 * Recovery for orphaned executions. Claims are written at turn start by
 * SessionExecution, so this sweep needs no cooperation from the previous
 * process: crash, SIGKILL, isolate eviction, and graceful restart all leave
 * the same durable signature.
 *
 * Recovery is at-least-once: local coordination prevents concurrent drains,
 * not repeated external side effects after a crash.
 *
 * The sweep assumes every orphaned claim's owner is dead. The managed-server
 * protocol guarantees this: a successor is only spawned after the previous
 * process is confirmed dead (client service `kill`/`evict` poll the PID), the
 * registration lock admits one managed server at a time, and unregistered
 * servers sharing the database never sweep. The service is inert until called
 * — the managed server invokes it at boot; embedders may call it from their
 * own start-up.
 */
export class Service extends Context.Service<Service, Interface>()("@zonecode/SessionRestart") {}

export const layer = (options?: Options) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const store = yield* SessionStore.Service
      const execution = yield* SessionExecution.Service
      const bus = yield* Bus.Service
      const jobs = yield* Job.Service
      const inbox = yield* SessionInbox.Service
      const instances = yield* Instance.Service
      const db = (yield* Database.Service).db
      const scope = yield* Effect.scope
      const maxAttempts = options?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS

      const prepareResume = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
        // Durable before the resume runs, so a crash inside the resumed turn is
        // counted by the next sweep and the budget cannot be dodged.
        const attempts = yield* store.countResume(sessionID)
        if (attempts === undefined) return false
        if (attempts > maxAttempts) {
          // Terminalize instead: the release hook clears the claim, resets the counter and
          // silences the doorbell atomically with the terminal event.
          yield* bus.publish(
            SessionEvent.Execution.Failed,
            { sessionID, error: RESUME_EXHAUSTED },
            {
              commit: () => store.release(sessionID).pipe(Effect.andThen(SessionDoorbell.silence(db, sessionID))),
            },
          )
          return false
        }
        yield* bus.publish(SessionEvent.Synthetic, {
          sessionID,
          text: CONTINUE_AFTER_SERVER_RESTART,
          description: "Continuing after restart",
          metadata: { notice: "restart" },
        })
        return true
      })

      // Upgrade → downgrade → re-upgrade: older binaries still mark restarts with wake_on_restart and ignore
      // session_v2.doorbell, so transfer any wakes they wrote before recovering anything.
      const transferWakeOnRestart = Effect.fnUntraced(function* () {
        yield* db
          .transaction(() =>
            Effect.gen(function* () {
              yield* db.run(sql`
                UPDATE session_v2
                SET doorbell = 1, time_updated = time_updated
                WHERE id IN (SELECT session_id FROM session_inbox WHERE wake_on_restart = 1)
              `)
              yield* db.run(sql`UPDATE session_inbox SET wake_on_restart = 0 WHERE wake_on_restart = 1`)
            }),
          )
          .pipe(Effect.orDie)
      })

      const restartMessage = (
        background: Job.Background,
        recovery: Job.Recovery,
        failure?: string,
      ) => {
        const state = background.status === "running" ? "cancelled" : background.status
        if (recovery.kind === "shell") {
          const text =
            background.status === "running"
              ? "Command cancelled because the server restarted"
              : state === "completed"
                ? (background.output ?? "Command completed")
                : state === "error"
                  ? (background.error ?? "Command failed")
                  : "Command cancelled"
          return {
            description: recovery.command,
            ...ShellResult.notification({
              jobID: background.id,
              shellID: recovery.shellID,
              command: recovery.command,
              state,
              text,
            }),
          }
        }
        if (recovery.kind === "video") {
          const body =
            background.status === "running"
              ? `Video request for ${recovery.path} couldn't be saved after the server restarted: ${failure ?? "an unexpected recovery error"}.`
              : state === "completed"
                ? (background.output ?? `Video request finished. Saved video: ${recovery.path}.`)
                : state === "error"
                  ? (background.error ?? `Video request failed for ${recovery.path}.`)
                  : `Video request for ${recovery.path} was cancelled.`
          return {
            description: "Video generation",
            text: VideoGenerateTool.notice({ id: background.id, state, body }),
            metadata: { source: VideoGenerateTool.name, jobID: background.id, state, path: recovery.path },
          }
        }
        const body =
          background.status === "running"
            ? `Image request for ${recovery.path} was cancelled because the server restarted.`
            : state === "completed"
              ? (background.output ?? `Image request finished. Saved image: ${recovery.path} (${recovery.model}).`)
              : state === "error"
                ? (background.error ?? `Image request failed for ${recovery.path}.`)
                : `Image request for ${recovery.path} was cancelled.`
        return {
          description: "Image generation",
          text: ImageGenerateTool.notice({ id: background.id, state, body }),
          metadata: {
            source: "generate_image",
            jobID: background.id,
            state,
            path: recovery.path,
          },
        }
      }

      const recoverToolJob = Effect.fnUntraced(function* (
        background: Job.Background,
        recovery: Job.Recovery,
        notices: Notices,
        /** A Code Mode interruption notice wakes its idle owner, which has no execution left to report it. */
        notice?: { readonly resume: boolean },
        /** Why a still-running video job could not be recovered, reported instead of guessing a cause. */
        failure?: string,
      ) {
        const delivered = yield* notices
          .synthetic({
            id: background.notificationID,
            sessionID: recovery.sessionID,
            ...restartMessage(background, recovery, failure),
            // Restart notices must not revive idle owners of long-lived background tools.
            // Interrupted executions resume separately after their notices are admitted.
            resume: notice?.resume ?? false,
          })
          .pipe(
            Effect.as(true),
            // The owner may be deleted after the pending row was read; the notice is owed
            // to nobody, so acknowledge the row instead of failing the whole sweep.
            Effect.catchTag("Session.NotFoundError", () => Effect.succeed(true)),
            // Retain the owner's row: the conflict proves another item already owns the ID,
            // so deleting it would lose the notice without admitting anything.
            Effect.catchTag("Session.SyntheticConflictError", (error) =>
              Effect.logWarning("Failed to admit recovered tool notification due to ID conflict", {
                notificationID: background.notificationID,
                sessionID: recovery.sessionID,
                error,
              }).pipe(Effect.as(false)),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning("Unexpected failure delivering recovered tool notification", {
                    notificationID: background.notificationID,
                    sessionID: recovery.sessionID,
                    cause,
                  }).pipe(Effect.as(false)),
            ),
          )
        if (!delivered) return delivered
        yield* jobs.completeBackground(background.notificationID)
        return delivered
      })

      // The video service keeps polling a running video itself, here or in another server, so the tool's wait, copy and
      // notice just continue. Without the session's Location it is reported as lost.
      const recoverVideoJob = Effect.fnUntraced(function* (
        background: Job.Background,
        recovery: Extract<Job.Recovery, { kind: "video" }>,
        notices: Notices,
      ) {
        if (background.status !== "running") return yield* recoverToolJob(background, recovery, notices)
        const session = yield* store.get(recovery.sessionID)
        if (!session)
          return yield* recoverToolJob(background, recovery, notices, undefined, "its session no longer exists")
        const optional = <I, S>(service: Context.Service<I, S>) =>
          Effect.map(Effect.serviceOption(service), Option.getOrUndefined)
        const recovered = yield* Effect.all([
          optional(VideoGeneration.Service),
          optional(BlobStore.Service),
          optional(Environment.Service),
          optional(Environments.Service),
          optional(FileAccess.Service),
          optional(Permission.Service),
        ]).pipe(
          instances.provide(session),
          Effect.map((services) => ({ _tag: "Available" as const, services })),
          Effect.catchTag("FileSystem.DirectoryNotFoundError", () =>
            Effect.succeed({ _tag: "DirectoryNotFound" as const }),
          ),
        )
        if (recovered._tag === "DirectoryNotFound")
          return yield* recoverToolJob(background, recovery, notices, undefined, "its project folder no longer exists")
        const [videos, blobs, environment, environments, access, permission] = recovered.services
        if (!videos || !blobs || !environment)
          return yield* recoverToolJob(background, recovery, notices, undefined, "an unexpected recovery error")
        const trackBase = {
          jobs,
          sessions: notices,
          videos,
          blobs,
          scope,
          notificationID: background.notificationID,
          sessionID: recovery.sessionID,
          videoID: recovery.videoID,
          path: recovery.path,
        }
        if (!recovery.target) return yield* VideoGenerateTool.track({ ...trackBase, files: environment.files })
        if (!environments || !access || !permission)
          return yield* recoverToolJob(background, recovery, notices, undefined, "an unexpected recovery error")
        const target = recovery.target
        const environmentOf = (id: Environment.ID) =>
          id === environment.id ? Effect.succeed(environment) : environments.get(id)
        const targetEnvironment = yield* environmentOf(target.base.environment.id)
        const cwd = target.cwd
          ? { absolute: target.cwd.absolute, environment: yield* environmentOf(target.cwd.environment.id) }
          : undefined
        const resume = VideoGenerateTool.track({
          ...trackBase,
          files: targetEnvironment.files,
          authorization: {
            access,
            permission,
            context: {
              sessionID: recovery.sessionID,
              agent: target.agent ?? session.agent ?? Agent.defaultID,
              messageID: target.messageID,
              id: target.callID,
            },
            base: target.base,
            authorizedExternal: new Set(target.authorizedExternal),
          },
        })
        yield* cwd ? Effect.provideService(resume, Environment.CurrentWorkingDirectory, cwd) : resume
      })

      // The Shell of a session's Location, booted so it takes back the commands the daemon still runs for it.
      const shellOf = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
        const session = yield* store.get(sessionID)
        if (!session) return undefined
        return yield* Effect.serviceOption(Shell.Service).pipe(
          instances.provide(session),
          Effect.map(Option.getOrUndefined),
          // The session's directory is gone: its commands are reported like any lost background work.
          Effect.catchTag("FileSystem.DirectoryNotFoundError", () => Effect.succeed(undefined)),
        )
      })

      // A shell job the previous server left running is watched again if its command is still known (running or
      // finished during the restart); otherwise it is reported as lost.
      const recoverShellJob = Effect.fnUntraced(function* (
        background: Job.Background,
        recovery: Extract<Job.Recovery, { kind: "shell" }>,
        notices: Notices,
        reattached: Set<string>,
      ) {
        const shell = background.status === "running" ? yield* shellOf(recovery.sessionID) : undefined
        const info =
          shell && Schema.is(ID)(recovery.shellID)
            ? yield* shell.get(recovery.shellID).pipe(Effect.option)
            : Option.none()
        if (!shell || Option.isNone(info)) return yield* recoverToolJob(background, recovery, notices)
        reattached.add(info.value.id)
        yield* ShellTool.reattach({
          shell,
          jobs,
          sessions: notices,
          sessionID: recovery.sessionID,
          info: info.value,
          notificationID: background.notificationID,
        })
      })

      return Service.of({
        resumeSuspendedSessions: Effect.gen(function* () {
          yield* transferWakeOnRestart()
          const active = yield* execution.active
          let pending: Job.Background[] = [...(yield* jobs.pendingBackground)]
          const deadPending: Job.Background[] = []
          const keep = new Set([...active])
          const abandoned = new Set<SessionSchema.ID>(yield* store.abandonSubtrees({ keep }))
          if (abandoned.size > 0) {
            const remaining = new Set((yield* jobs.pendingBackground).map((background) => background.notificationID))
            const removed = pending.filter(
              (background) => background.status === "running" && !remaining.has(background.notificationID),
            )
            deadPending.push(...removed)
            pending = pending.filter((background) => remaining.has(background.notificationID))
          }
          const state = { defer: true }
          const deferredPoke = (sessionID: SessionSchema.ID) => (state.defer ? Effect.void : execution.poke(sessionID))
          const notices: Notices = {
            synthetic: SessionSynthetic.make(store, inbox, deferredPoke),
          }
          yield* Effect.gen(function* () {
            const recoverable = Effect.fnUntraced(function* (background: Job.Background) {
              return (yield* jobs.get(background.id))?.status !== "running"
            })
            const reattached = new Set<string>()
            for (const background of deadPending) yield* jobs.completeBackground(background.notificationID)
            yield* Effect.forEach(
              pending,
              Effect.fnUntraced(function* (background) {
                const recovery = background.recovery
                if (!(yield* recoverable(background))) return
                if (recovery.kind === "shell") return yield* recoverShellJob(background, recovery, notices, reattached)
                if (recovery.kind === "video") return yield* recoverVideoJob(background, recovery, notices)
                yield* recoverToolJob(background, recovery, notices)
              }),
              { discard: true },
            )
            const resumed = yield* execution.active
            const direct = yield* Effect.filter(
              (yield* store.listSuspended()).filter((sessionID) => !resumed.has(sessionID)),
              Effect.fnUntraced(function* (sessionID) {
                return yield* prepareResume(sessionID)
              }),
            )
            yield* Effect.forEach(
              direct,
              Effect.fnUntraced(function* (sessionID) {
                yield* execution
                  .resume(sessionID, { continued: true })
                  .pipe(Effect.ignore, Effect.forkIn(scope, { startImmediately: true }))
              }),
              { concurrency: "unbounded", discard: true },
            )
          })
          // Phase 4: only after Phases 1-3 complete normally, every doorbell left ringing without
          // a claim gets its drain after clearing stale bells whose work is already gone.
          state.defer = false
          yield* SessionDoorbell.listRinging(db).pipe(
            Effect.flatMap((ringing) =>
              Effect.forEach(
                ringing,
                (sessionID) =>
                  Effect.suspend(() =>
                    (execution.silenceIdle?.(sessionID) ?? Effect.succeed(false)).pipe(
                      Effect.flatMap((silenced) => (silenced ? Effect.void : execution.poke(sessionID))),
                    ),
                  ).pipe(Effect.ignoreCause),
                { discard: true },
              ),
            ),
            Effect.ignoreCause,
          )
        }),
      })
    }),
  )

export const node = makeGlobalNode({
  service: Service,
  layer: layer(),
  deps: [
    SessionStore.node,
    SessionExecution.node,
    Bus.node,
    Job.node,
    Session.node,
    SessionInbox.node,
    Instance.node,
    Database.node,
  ],
})
