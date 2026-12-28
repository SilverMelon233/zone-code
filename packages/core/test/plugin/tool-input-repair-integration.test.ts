import { expect } from "bun:test"
import { Effect, Schema } from "effect"
import { Agent } from "@zonecode/core/agent"
import { Plugin } from "@zonecode/core/plugin"
import { ToolInputRepairPlugin } from "@zonecode/core/plugin/tool-input-repair"
import { Session } from "@zonecode/core/session"
import { SessionMessage } from "@zonecode/core/session/message"
import { Tool } from "@zonecode/core/tool"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const identity = {
  sessionID: Session.ID.make("ses_repair"),
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_repair"),
}

it.effect("repairs tool input before validating its original schema", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const registry = yield* Tool.Service
    const executed: unknown[] = []
    yield* plugins.activate([
      { ...ToolInputRepairPlugin.Plugin, revision: "1" },
      {
        id: "repairable-tool",
        revision: "1",
        effect: (ctx) =>
          ctx.tool.transform((draft) =>
            draft.add({
              name: "repairable",
              description: "Repairable",
              input: Schema.Struct({ count: Schema.Int, enabled: Schema.Boolean }),
              execute: (input) => Effect.sync(() => executed.push(input)).pipe(Effect.as({ content: "ok" })),
            }),
          ),
      },
    ])
    const snapshot = yield* registry.snapshot()
    yield* snapshot.execute({
      ...identity,
      call: {
        type: "tool-call",
        id: "call-repair",
        name: "repairable",
        input: '{"count":"2","enabled":"true","extra":true}',
      },
    })
    expect(executed).toEqual([{ count: 2, enabled: true }])

    yield* registry.transform((draft) => {
      draft.update("repairable", (tool) => {
        tool.input = Schema.Struct({ count: Schema.Boolean, enabled: Schema.Boolean })
      })
    })
    const updated = yield* registry.snapshot()
    yield* updated.execute({
      ...identity,
      call: {
        type: "tool-call",
        id: "call-updated",
        name: "repairable",
        input: { count: "false", enabled: "true" },
      },
    })
    expect(executed).toEqual([
      { count: 2, enabled: true },
      { count: false, enabled: true },
    ])

    yield* registry.transform((draft) => draft.remove("repairable"))
    const removed = yield* registry.snapshot()
    expect(
      (yield* removed
        .execute({
          ...identity,
          call: { type: "tool-call", id: "call-removed", name: "repairable", input: {} },
        })
        .pipe(Effect.flip)).message,
    ).toBe('No tool named "repairable" is currently available. Please use a tool from the available tool list.')
  }),
)

it.effect("runs a call to another harness's tool name as the matching tool and says so", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const registry = yield* Tool.Service
    const executed: unknown[] = []
    yield* plugins.activate([
      { ...ToolInputRepairPlugin.Plugin, revision: "1" },
      {
        id: "shell-tool",
        revision: "1",
        effect: (ctx) =>
          ctx.tool.transform((draft) =>
            draft.add({
              name: "shell",
              description: "Shell",
              input: Schema.Struct({ command: Schema.String, timeout: Schema.optionalKey(Schema.Int) }),
              execute: (input) => Effect.sync(() => executed.push(input)).pipe(Effect.as({ content: "done" })),
            }),
          ),
      },
    ])
    const snapshot = yield* registry.snapshot()
    const result = yield* snapshot.execute({
      ...identity,
      call: { type: "tool-call", id: "call-bash", name: "bash", input: { command: "ls", timeout: "5000" } },
    })
    expect(executed).toEqual([{ command: "ls", timeout: 5000 }])
    expect(result.content).toEqual([
      {
        type: "text",
        text: '<tool-repair>\nThere is no "bash" tool, so this ran as "shell". Call "shell" next time.\n</tool-repair>',
      },
      { type: "text", text: "done" },
    ])

    const direct = yield* snapshot.execute({
      ...identity,
      call: { type: "tool-call", id: "call-shell", name: "shell", input: { command: "pwd" } },
    })
    expect(direct.content).toEqual([{ type: "text", text: "done" }])

    // A call rejected before it runs leaves no note behind for a later call with the same ID.
    yield* snapshot
      .execute({
        ...identity,
        call: { type: "tool-call", id: "call-reused", name: "bash", input: { command: "ls" } },
        definitions: new Map(),
      })
      .pipe(Effect.flip)
    const reused = yield* snapshot.execute({
      ...identity,
      call: { type: "tool-call", id: "call-reused", name: "shell", input: { command: "pwd" } },
    })
    expect(reused.content).toEqual([{ type: "text", text: "done" }])
  }),
)

it.effect("keeps undeclared keys when a required key is missing so the error shows them", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const registry = yield* Tool.Service
    const executed: unknown[] = []
    yield* plugins.activate([
      { ...ToolInputRepairPlugin.Plugin, revision: "1" },
      {
        id: "edit-tool",
        revision: "1",
        effect: (ctx) =>
          ctx.tool.transform((draft) =>
            draft.add({
              name: "edit",
              description: "Edit",
              input: Schema.Struct({ path: Schema.String, oldString: Schema.String, newString: Schema.String }),
              execute: (input) => Effect.sync(() => executed.push(input)).pipe(Effect.as({ content: "ok" })),
            }),
          ),
      },
    ])
    const snapshot = yield* registry.snapshot()
    const failed = yield* snapshot
      .execute({
        ...identity,
        call: {
          type: "tool-call",
          id: "call-wrong-keys",
          name: "edit",
          input: { path: "a.ts", old_string: "a", new_string: "b" },
        },
      })
      .pipe(Effect.flip)
    expect(failed.message).toContain("oldString")
    expect(failed.message).toContain("old_string")
    expect(failed.message).toContain("new_string")

    yield* snapshot.execute({
      ...identity,
      call: {
        type: "tool-call",
        id: "call-extra-key",
        name: "edit",
        input: { path: "a.ts", oldString: "a", newString: "b", extra: true },
      },
    })
    expect(executed).toEqual([{ path: "a.ts", oldString: "a", newString: "b" }])
  }),
)
