import { describe, expect } from "bun:test"
import { Message } from "@zonecode/ai/effect"
import { Agent } from "@zonecode/core/agent"
import { Config } from "@zonecode/core/config"
import { Database } from "@zonecode/core/database/database"
import { Location } from "@zonecode/core/location"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHooks } from "@zonecode/core/plugin/hooks"
import { PluginHost } from "@zonecode/core/plugin/host"
import { Provider } from "@zonecode/core/provider"
import { Session } from "@zonecode/core/session"
import { SessionExecution } from "@zonecode/core/session/execution"
import { SessionInbox } from "@zonecode/core/session/inbox"
import { Tool } from "@zonecode/core/tool"
import { CrossSessionTools } from "@zonecode/core/tool/plugin/cross-session"
import { Document, Info } from "@zonecode/schema/config"
import { ConfigExperimental } from "@zonecode/schema/config/experimental"
import { Model } from "@zonecode/schema/model"
import { Effect, Layer } from "effect"
import { Environment } from "@zonecode/core/environment/index"
import { makeLocationNode } from "@zonecode/util/effect/app-node"
import { ChildProcessSpawner } from "effect/process"
import { CrossSpawnSpawner } from "@zonecode/util/cross-spawn-spawner"
import { testEffect } from "./lib/effect"
import { executeTool, toolIdentity } from "./lib/tool"
import { makePluginTestLayer } from "./plugin/fixture"
import { localWorkspaceConnector } from "./fixture/location"

const localEnvironment = Environment.node.replace(
  makeLocationNode({
    service: Environment.Service,
    layer: Layer.effect(
      Environment.Service,
      Effect.map(ChildProcessSpawner.ChildProcessSpawner, (spawner) => Environment.local(spawner)),
    ),
    deps: [CrossSpawnSpawner.node],
  }),
)

const it = testEffect(
  makePluginTestLayer(undefined, undefined, [
    SessionExecution.node.replace(SessionExecution.noopLayer),
    localWorkspaceConnector,
    localEnvironment,
  ]),
)

const setup = Effect.gen(function* () {
  const agents = yield* Agent.Service
  const sessions = yield* Session.Service
  const registry = yield* Tool.Service
  const location = yield* Location.Service
  yield* CrossSessionTools.Plugin.effect(yield* PluginHost.make(yield* Plugin.Service, "test"))
  yield* agents.transform((editor) => editor.update(Agent.defaultID, (agent) => void (agent.mode = "primary")))
  const root = () => sessions.create({ zone: "test" })
  const child = (parentID: Session.ID) => sessions.create({ parentID })
  const run = (sessionID: Session.ID, tool: string, input: Record<string, unknown>) =>
    Effect.map(executeTool(registry, {
      sessionID,
      ...toolIdentity,
      call: { type: "tool-call", id: "call-cross-session", name: tool, input },
    }), (result) =>
      result.status === "completed"
        ? ((result.output as Record<string, unknown> | undefined) ?? JSON.parse(result.content?.[0]?.type === "text" ? result.content[0].text : "{}"))
        : result.error?.message ?? "",
    )
  const call = (sessionID: Session.ID, route: string, input: Record<string, unknown> = {}) =>
    run(sessionID, `zonecode_session_${route}`, input).pipe(Effect.map((value) => (typeof value === "string" ? value : JSON.stringify(value))))
  return { root, child, run, call, ref: location }
})

describe("cross-session tools", () => {
  it.effect("create delivers its prompt with the calling session as the origin", () =>
    Effect.gen(function* () {
      const { root, call } = yield* setup
      const db = (yield* Database.Service).db
      const caller = yield* root()
      const created = JSON.parse(yield* call(caller.id, "create", { prompt: "hi" })) as { sessionID: Session.ID; directory: string }
      expect(created.directory).toBe("/home/test")
      expect(yield* SessionInbox.list(db, created.sessionID)).toMatchObject([
        { payload: { metadata: { [CrossSessionTools.originKey]: { sessionID: caller.id } } } },
      ])
    }),
  )

  it.effect("create refuses an agent that can't run a session", () =>
    Effect.gen(function* () {
      const { root, call } = yield* setup
      const caller = yield* root()
      expect(yield* call(caller.id, "create", { agent: "compaction" })).toContain(
        "Agent compaction can't run a session.",
      )
    }),
  )

  it.effect("prompt delivers to the caller itself and to a subagent", () =>
    Effect.gen(function* () {
      const { root, child, call } = yield* setup
      const db = (yield* Database.Service).db
      const caller = yield* root()
      const subagent = yield* child(caller.id)
      const prompt = (to: Session.ID) =>
        call(caller.id, "prompt", { sessionID: to, text: "hi" })
      expect(JSON.parse(yield* prompt(caller.id))).toEqual({ delivered: true })
      expect(yield* SessionInbox.list(db, caller.id)).toMatchObject([
        { payload: { metadata: { [CrossSessionTools.originKey]: { sessionID: caller.id } } } },
      ])
      expect(JSON.parse(yield* prompt(subagent.id))).toEqual({ delivered: true })
    }),
  )

  it.effect("prompt from a subagent reaches its parent and another top-level session", () =>
    Effect.gen(function* () {
      const { root, child, call } = yield* setup
      const parent = yield* root()
      const other = yield* root()
      const subagent = yield* child(parent.id)
      const prompt = (to: Session.ID) =>
        call(subagent.id, "prompt", { sessionID: to, text: "hi" })
      expect(JSON.parse(yield* prompt(parent.id))).toEqual({ delivered: true })
      expect(JSON.parse(yield* prompt(other.id))).toEqual({ delivered: true })
    }),
  )

  it.effect("refuses a subagent caller at the subagent depth limit", () =>
    Effect.gen(function* () {
      const { root, child, call } = yield* setup
      const config = yield* Config.Test
      const subagent = yield* child((yield* root()).id)
      const nested = yield* child(subagent.id)
      const create = (id: Session.ID) => call(id, "create", {})
      expect(JSON.parse(yield* create(subagent.id))).toMatchObject({ directory: "/home/test" })
      expect(yield* create(nested.id)).toContain(
        "Subagent depth limit reached (2), so this session can't reach other sessions.",
      )
      yield* config.setEntries([
        new Document({
          type: "document",
          info: new Info({ experimental: new ConfigExperimental.Info({ subagent_depth: 1 }) }),
        }),
      ])
      expect(yield* create(subagent.id)).toContain(
        "Subagent depth limit reached (1), so this session can't reach other sessions.",
      )
    }),
  )

  it.effect("puts the origin notice before a prompt from another session", () =>
    Effect.gen(function* () {
      const { root } = yield* setup
      const hooks = yield* PluginHooks.Service
      const caller = yield* root()
      const event = {
        sessionID: caller.id,
        agent: Agent.defaultID,
        model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("test") }),
        system: [],
        messages: [
          {
            ...Message.user("hi"),
            metadata: { [CrossSessionTools.originKey]: { sessionID: Session.ID.make("ses_sender") } },
          },
        ],
        tools: {},
        options: {},
      }
      yield* hooks.trigger("session", "context", event)
      expect(event.messages.map((message) => message.content)).toMatchObject([
        [{ type: "text", text: "[From session ses_sender — respond normally here, do not reply back unless asked]" }],
        [{ type: "text", text: "hi" }],
      ])
    }),
  )
})
