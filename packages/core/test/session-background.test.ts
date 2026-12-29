import { describe, expect } from "bun:test"
import { Effect } from "effect"
import type { Job } from "@zonecode/core/job"
import { SessionBackground } from "@zonecode/core/session/background"
import { SessionSchema } from "@zonecode/core/session/schema"
import { it } from "./lib/effect"

const root = SessionSchema.ID.make("ses_root")
const other = SessionSchema.ID.make("ses_other")

describe("SessionBackground.outstanding", () => {
  it.effect("includes background jobs owned by the session", () =>
    Effect.gen(function* () {
      const persistent = {
        kind: "shell" as const,
        sessionID: root,
        shellID: "sh_persistent",
        command: "serve",
        persistent: true,
      }
      const items = yield* SessionBackground.outstanding(
        {
          runningBackground: Effect.succeed([
            persistent,
            { kind: "shell" as const, sessionID: root, shellID: "sh_owned", command: "bun test" },
            { kind: "image" as const, sessionID: other, path: "/tmp/x.png", model: "test/painter" },
          ]),
        },
        root,
      )
      expect(items).toEqual([
        { kind: "shell", sessionID: root, shellID: "sh_persistent", command: "serve" },
        { kind: "shell", sessionID: root, shellID: "sh_owned", command: "bun test" },
      ])
    }),
  )
})

describe("SessionBackground.blocking", () => {
  const shell = (sessionID: SessionSchema.ID, shellID: string, persistent = false): Job.Recovery => ({
    kind: "shell",
    sessionID,
    shellID,
    command: "bun test",
    ...(persistent ? { persistent: true } : {}),
  })
  const image = (sessionID: SessionSchema.ID, path: string): Job.Recovery => ({
    kind: "image",
    sessionID,
    path,
    model: "test/painter",
  })
  const jobsFor = (unacknowledgedBackground: ReadonlyArray<Job.Recovery>) => ({
    unacknowledgedBackground: Effect.succeed(
      unacknowledgedBackground.map((recovery, index) => ({
        id: recovery.kind === "shell" ? recovery.shellID : `job_${index}`,
        recovery,
      })),
    ),
  })

  it.effect("returns unacknowledged jobs of the session and skips persistent shells", () =>
    Effect.gen(function* () {
      const items = yield* SessionBackground.blocking(root, {
        jobs: jobsFor([shell(root, "sh_persistent", true), shell(root, "sh_owned"), image(root, "/tmp/out.png")]),
      })
      expect(items).toEqual([
        { kind: "job", id: "sh_owned", recovery: shell(root, "sh_owned") },
        { kind: "job", id: "job_2", recovery: image(root, "/tmp/out.png") },
      ])
    }),
  )

  it.effect("ignores work owned by another session", () =>
    Effect.gen(function* () {
      const items = yield* SessionBackground.blocking(root, {
        jobs: jobsFor([shell(other, "sh_other"), image(other, "/tmp/other.png")]),
      })
      expect(items).toEqual([])
    }),
  )
})

describe("SessionBackground.list", () => {
  const item = (id: string, sessionID: SessionSchema.ID, kind: "shell" | "image", status: Job.Status = "running") =>
    kind === "shell"
      ? { id, kind: "shell" as const, sessionID, status, time: { started: 0 }, shellID: id, command: "bun test" }
      : { id, kind: "image" as const, sessionID, status, time: { started: 0 }, path: "/tmp/a.png", model: "test/painter" }

  it.effect("filters by session, kind and status", () =>
    Effect.gen(function* () {
      const items = [item("sh_1", root, "shell"), item("sh_2", root, "shell", "completed"), item("img_1", other, "image")]
      const jobs = { backgroundJobs: Effect.succeed(items) }
      expect((yield* SessionBackground.list(jobs, { sessionID: root })).map((entry) => entry.id)).toEqual([
        "sh_1",
        "sh_2",
      ])
      expect(
        (yield* SessionBackground.list(jobs, { sessionID: root, status: "running" })).map((entry) => entry.id),
      ).toEqual(["sh_1"])
      expect((yield* SessionBackground.list(jobs, { kind: "image" })).map((entry) => entry.id)).toEqual(["img_1"])
    }),
  )
})
