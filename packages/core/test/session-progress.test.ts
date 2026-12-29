import { describe, expect } from "bun:test"
import { Effect, Option } from "effect"
import { Progress } from "@zonecode/schema/progress"
import { Agent } from "@zonecode/schema/agent"
import { Session } from "@zonecode/core/session"
import { SessionProgress } from "@zonecode/core/session/progress"
import { SessionMessage } from "@zonecode/core/session/message"
import { SessionMessageTable } from "../src/session/message-table.js"
import { Database } from "@zonecode/core/database/database"
import { eq } from "drizzle-orm"
import { Tool } from "@zonecode/core/tool"
import { ProgressTool } from "@zonecode/core/tool/plugin/progress"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { testEffect } from "./lib/effect"
import { executeTool, registerToolPlugin, toolIdentity, toolNodeReplacements } from "./lib/tool"
import { PluginTestLayer } from "./plugin/fixture"

const toolIt = testEffect(AppNodeBuilder.build(Tool.node, toolNodeReplacements()))
const it = testEffect(PluginTestLayer)

const validInput: Progress.Input = {
  objective: "Objective",
  goal: "Goal",
  items: [
    { id: "p1", content: "First", status: "in_progress" },
    { id: "p2", content: "Second", status: "pending" },
  ],
  next: ["Do the next thing"],
  blockers: [],
  decisions: ["Chose SQLite"],
}

describe("Progress schema", () => {
  toolIt.effect("accepts only the fixed progress format and rejects missing, extra or invalid fields", () =>
    Effect.sync(() => {
      expect(Option.isSome(Progress.decodeInput(validInput))).toBe(true)

      for (const bad of [
        { objective: "x" },
        { ...validInput, extra: 1 },
        { ...validInput, items: [{ id: "p1", content: "c", status: "done" }] },
        { ...validInput, items: [{ content: "c", status: "pending" }] },
        { ...validInput, objective: 1 },
        { ...validInput, items: [{ id: "p1", content: "c", status: "pending", extra: true }] },
      ])
        expect(Option.isNone(Progress.decodeInput(bad))).toBe(true)

      const state = { version: 1, ...validInput, updatedAt: 1 }
      expect(Option.isSome(Progress.decodeState(state))).toBe(true)
      expect(Option.isNone(Progress.decodeState({ ...state, version: 2 }))).toBe(true)
      expect(Option.isNone(Progress.decodeState({ ...state, extra: true }))).toBe(true)
      expect(Option.isNone(Progress.decodeState({ ...state, items: [{ id: "p1", content: "c", status: "done" }] }))).toBe(
        true,
      )
    }),
  )
})

describe("ProgressTool", () => {
  const setup = (agent: Agent.ID) =>
    Effect.gen(function* () {
      const writes: Array<{ sessionID: string; input: unknown }> = []
      const tools = yield* Tool.Service
      yield* registerToolPlugin(ProgressTool.Plugin, {
        session: {
          hook: () => Effect.succeed({ dispose: Effect.void }),
          progress: {
            get: () => Effect.succeed(undefined),
            put: ({ sessionID, input }: { sessionID: string; input: Progress.Input }) =>
              Effect.sync(() => {
                writes.push({ sessionID, input })
                return { version: 1 as const, ...input, updatedAt: 42 }
              }),
            reconcile: () => Effect.void,
          },
        } as never,
        tool: {
          transform: tools.transform,
          reload: tools.reload,
          list: tools.list,
          hook: () => Effect.die("unused tool hook"),
        },
      })
      return { tools, writes, agent }
    })

  toolIt.effect("writes the whole progress document and returns it with a summary", () =>
    Effect.gen(function* () {
      const { tools, writes } = yield* setup(Agent.ID.make("build"))
      const result = yield* executeTool(tools, {
        sessionID: Session.ID.make("ses_progress") as never,
        ...toolIdentity,
        call: { type: "tool-call", id: "call-progress", name: "progress", input: validInput },
      })
      expect(result.status).toBe("completed")
      expect(writes).toEqual([{ sessionID: "ses_progress", input: validInput }])
      expect(result.metadata).toEqual({ progress: { version: 1, ...validInput, updatedAt: 42 } })
      expect(result.content?.[0]).toMatchObject({
        type: "text",
        text: 'Progress updated: 0/2 completed, 1 in progress, 1 pending. In progress: "First"',
      })
    }),
  )

  toolIt.effect("rejects unknown fields at the tool boundary and advertises a closed input schema", () =>
    Effect.gen(function* () {
      const { tools, writes } = yield* setup(Agent.ID.make("build"))
      const definitions = yield* tools.snapshot().pipe(Effect.map((snapshot) => snapshot.definitions))
      expect(definitions.find((item) => item.name === "progress")?.inputSchema).toMatchObject({
        additionalProperties: false,
      })
      const result = yield* executeTool(tools, {
        sessionID: Session.ID.make("ses_progress_extra") as never,
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-progress-extra",
          name: "progress",
          input: { ...validInput, extra: true },
        },
      })
      expect(result.status).toBe("error")
      expect(result.error?.message).toContain("Invalid arguments")
      expect(writes).toEqual([])
    }),
  )

  toolIt.effect("rejects updates from any agent other than Build", () =>
    Effect.gen(function* () {
      const { tools, writes, agent } = yield* setup(Agent.ID.make("plan"))
      const result = yield* executeTool(tools, {
        sessionID: Session.ID.make("ses_progress_plan") as never,
        ...toolIdentity,
        agent,
        call: { type: "tool-call", id: "call-progress-plan", name: "progress", input: validInput },
      })
      expect(result.status).toBe("error")
      expect(result.error?.message).toContain("Only the Build agent")
      expect(writes).toEqual([])
    }),
  )
})

describe("SessionProgress service", () => {
  const createSession = Effect.gen(function* () {
    const sessions = yield* Session.Service
    return yield* sessions.create({ zone: "test", title: "Progress", agent: Agent.ID.make("build") })
  })

  const addAssistantTool = (sessionID: Session.ID, index: number, name: string, status: "completed" | "error" = "completed") =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: SessionMessage.ID.make(`msg_progress_tool_${index}`),
          session_id: sessionID,
          type: "assistant",
          seq: index + 1,
          data: {
            type: "assistant",
            agent: Agent.ID.make("build"),
            model: { id: "m", providerID: "p" },
            content: [
              {
                type: "tool",
                id: `call_${index}`,
                name,
                state:
                  status === "completed"
                    ? {
                        status: "completed",
                        input: {},
                        content: [{ type: "text", text: "ok" }],
                        ...(name === "progress" ? { metadata: { progress: { version: 1, ...validInput, updatedAt: 1 } } } : {}),
                      }
                    : {
                        status: "error",
                        input: {},
                        error: { type: "tool.execution", message: "failed" },
                      },
                time: { created: 1, completed: 1 },
              },
            ],
            time: { created: 1, completed: 1 },
          },
        } as never)
        .run()
        .pipe(Effect.orDie)
    })

  it.live("stores one strict progress document per session and updates it in place", () =>
    Effect.gen(function* () {
      const session = yield* createSession
      const progress = yield* SessionProgress.Service
      expect(yield* progress.read(session.id)).toBeUndefined()
      const written = yield* progress.put(session.id, validInput)
      expect(written).toMatchObject({ version: 1, ...validInput })
      expect(written.updatedAt).toBeGreaterThan(0)
      expect(yield* progress.read(session.id)).toEqual(written)

      const replaced = yield* progress.put(session.id, { ...validInput, goal: "New goal", items: [] })
      expect(replaced.goal).toBe("New goal")
      expect(replaced.items).toEqual([])
      expect(yield* progress.read(session.id)).toEqual(replaced)

      // A fork copies the progress snapshot.
      const sessions = yield* Session.Service
      const { db } = yield* Database.Service
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: SessionMessage.ID.make("msg_progress_fork_user"),
          session_id: session.id,
          type: "user",
          seq: 1,
          data: { type: "user", text: "Hello", files: [], agents: [], time: { created: 1 } },
        } as never)
        .run()
        .pipe(Effect.orDie)
      const forked = yield* sessions.fork({ sessionID: session.id })
      expect(yield* progress.read(forked.id)).toEqual(replaced)

      yield* progress.clear(session.id)
      expect(yield* progress.read(session.id)).toBeUndefined()
      expect(yield* progress.read(forked.id)).toEqual(replaced)
    }),
  )

  it.live("forces progress after 20 non-progress tool calls, counts failures, ignores progress calls, and resets on progress", () =>
    Effect.gen(function* () {
      const session = yield* createSession
      const progress = yield* SessionProgress.Service
      const agent = Agent.ID.make("build")

      // The first check takes the existing history as the baseline.
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "none" })

      for (let i = 0; i < 19; i++) yield* addAssistantTool(session.id, i, "read")
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "none" })

      // Failed calls count as calls too.
      yield* addAssistantTool(session.id, 19, "shell", "error")
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "force", reason: "tools" })

      // Plan never forces progress.
      expect(yield* progress.decide({ sessionID: session.id, agent: Agent.ID.make("plan") })).toEqual({
        _tag: "none",
      })

      // A successful progress call resets the count; progress calls themselves never count.
      yield* addAssistantTool(session.id, 20, "progress")
      yield* progress.put(session.id, { ...validInput, goal: "After update" })
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "none" })
    }),
  )

  it.live("forces progress once after a completed compaction", () =>
    Effect.gen(function* () {
      const session = yield* createSession
      const progress = yield* SessionProgress.Service
      const agent = Agent.ID.make("build")
      yield* progress.put(session.id, validInput)
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "none" })

      const { db } = yield* Database.Service
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: SessionMessage.ID.make("msg_progress_compaction"),
          session_id: session.id,
          type: "compaction",
          seq: 1,
          data: {
            status: "completed",
            reason: "auto",
            summary: "Earlier work",
            time: { created: 1 },
          },
        } as never)
        .run()
        .pipe(Effect.orDie)

      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({
        _tag: "force",
        reason: "compaction",
      })
      yield* progress.put(session.id, { ...validInput, goal: "After compaction" })
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "none" })
    }),
  )

  it.live("records a blocker and stops forcing after three consecutive missed forced updates", () =>
    Effect.gen(function* () {
      const session = yield* createSession
      const progress = yield* SessionProgress.Service
      const agent = Agent.ID.make("build")
      yield* progress.put(session.id, validInput)
      for (let i = 0; i < 20; i++) yield* addAssistantTool(session.id, i, "read")

      for (let i = 0; i < 3; i++)
        expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "force", reason: "tools" })
      const blocked = yield* progress.decide({ sessionID: session.id, agent })
      expect(blocked._tag).toBe("blocked")
      const stored = yield* progress.read(session.id)
      expect(stored?.blockers).toContain("The model did not call the progress tool after repeated forced updates.")
      expect(stored?.objective).toBe(validInput.objective)
      expect(yield* progress.decide({ sessionID: session.id, agent })).toEqual({ _tag: "none" })
    }),
  )

  it.live("restores the progress snapshot from the surviving transcript when a revert commits", () =>
    Effect.gen(function* () {
      const session = yield* createSession
      const progress = yield* SessionProgress.Service
      const sessions = yield* Session.Service
      const first = yield* progress.put(session.id, validInput)
      // A progress tool call in the surviving transcript carries the snapshot.
      const { db } = yield* Database.Service
      const messageID = SessionMessage.ID.make("msg_progress_call")
      const assistant = {
        id: messageID,
        session_id: session.id,
        type: "assistant" as const,
        seq: 1,
        data: {
          type: "assistant" as const,
          agent: Agent.ID.make("build"),
          model: { id: "m", providerID: "p" },
          content: [
            {
              type: "tool" as const,
              id: "call_1",
              name: "progress",
              state: {
                status: "completed" as const,
                input: validInput,
                content: [{ type: "text" as const, text: "ok" }],
                metadata: { progress: first },
              },
              time: { created: 1, completed: 1 },
            },
          ],
          time: { created: 1, completed: 1 },
        },
      }
      yield* db.insert(SessionMessageTable).values(assistant as never).run().pipe(Effect.orDie)
      yield* progress.put(session.id, { ...validInput, goal: "Later progress" })
      yield* progress.reconcileRevert(session.id)
      expect((yield* progress.read(session.id))?.goal).toBe(validInput.goal)
      // No progress in the surviving transcript clears the stored snapshot.
      yield* db.delete(SessionMessageTable).where(eq(SessionMessageTable.id, messageID)).run().pipe(Effect.orDie)
      yield* progress.reconcileRevert(session.id)
      expect(yield* progress.read(session.id)).toBeUndefined()
      expect(sessions).toBeDefined()
    }),
  )
})

describe("Prompt locale", () => {
  it.live("persists locale on create, switches it, and forks inherit it", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const created = yield* sessions.create({
        zone: "test",
        title: "Locale",
        locale: "zh",
        agent: Agent.ID.make("build"),
      })
      expect(created.locale).toBe("zh")
      yield* sessions.switchLocale({ sessionID: created.id, locale: "en" })
      expect((yield* sessions.get(created.id)).locale).toBe("en")
      const { db } = yield* Database.Service
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: SessionMessage.ID.make("msg_locale_fork_user"),
          session_id: created.id,
          type: "user",
          seq: 1,
          data: { type: "user", text: "Hello", files: [], agents: [], time: { created: 1 } },
        } as never)
        .run()
        .pipe(Effect.orDie)
      const forked = yield* sessions.fork({ sessionID: created.id })
      expect(forked.locale).toBe("en")
      expect(forked.metadata).toBeUndefined()
    }),
  )

  it.live("renders progress context guidance in Chinese for zh sessions", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ zone: "test", title: "Progress zh", agent: Agent.ID.make("build") })
      const entries = yield* (yield* Effect.promise(() => import("@zonecode/core/session/instruction-entry"))).Service
      const { SessionProgressInstructions } = yield* Effect.promise(() => import("@zonecode/core/session/progress-instructions"))
      const { Instructions } = yield* Effect.promise(() => import("@zonecode/core/instructions/index"))
      const { SessionProgress } = yield* Effect.promise(() => import("@zonecode/core/session/progress"))
      const progress = yield* SessionProgress.Service
      yield* progress.put(session.id, validInput)
      const zhSource = SessionProgressInstructions.source(session.id, entries, "zh")
      const zhValues = Object.fromEntries((yield* Instructions.read(zhSource)).map((item) => [item.key, item.value]))
      const zh = JSON.stringify(Instructions.renderInitial(zhSource, zhValues))
      expect(zh).toContain("总体目标")
      expect(zh).toContain("阶段目标")
      const enSource = SessionProgressInstructions.source(session.id, entries, "en")
      const enValues = Object.fromEntries((yield* Instructions.read(enSource)).map((item) => [item.key, item.value]))
      expect(JSON.stringify(Instructions.renderInitial(enSource, enValues))).toContain("Objective")
    }),
  )
})
