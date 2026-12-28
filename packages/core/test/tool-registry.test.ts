import { describe, expect } from "bun:test"
import { Agent } from "@zonecode/core/agent"
import { Bus } from "@zonecode/core/bus"
import { Permission } from "@zonecode/core/permission"
import { Flag } from "@zonecode/core/flag"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Image } from "@zonecode/core/image"
import { PluginHooks } from "@zonecode/core/plugin/hooks"
import { Session } from "@zonecode/core/session"
import { SessionMessage } from "@zonecode/core/session/message"
import { State } from "@zonecode/core/state"
import { Tool } from "@zonecode/core/tool"
import type { Info } from "@zonecode/schema/tool"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { executeTool, toolDefinitions, toolNodeReplacements } from "./lib/tool"
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Schema,
  SchemaGetter,
  SchemaIssue,
  Scope,
} from "effect"
import { z } from "zod"
import { testEffect } from "./lib/effect"

const imageStore = Layer.mock(Image.Service, {
  normalize: (resource, content) => {
    if (resource === "corrupt.png") return Effect.fail(new Image.DecodeError({ resource }))
    if (resource === "passthrough.png") return Effect.succeed(content)
    if (resource === "unavailable.png") return Effect.fail(new Image.ResizerUnavailableError())
    if (resource === "too-large.png")
      return Effect.fail(
        new Image.SizeError({
          resource,
          width: 9_000,
          height: 9_000,
          bytes: content.content.length,
          maxWidth: 2_000,
          maxHeight: 2_000,
          maxBytes: 5,
        }),
      )
    return Effect.succeed({
      ...content,
      content: Buffer.from(`${Buffer.from(content.content, "base64").toString()} normalized`).toString("base64"),
      mime: "image/jpeg",
    })
  },
})
const registryLayer = AppNodeBuilder.build(LayerNode.group([Tool.node, PluginHooks.node, Bus.node]), [
  ...toolNodeReplacements(),
  Image.node.replace(imageStore),
])
const it = testEffect(registryLayer.pipe(Layer.provide(Layer.succeed(Flag.Overrides, undefined))))
const identity = {
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_registry"),
}
const sessionID = Session.ID.make("ses_registry")
const call = (name: string, id = `call-${name}`): Parameters<Tool.Snapshot["execute"]>[0] => ({
  sessionID,
  ...identity,
  call: { type: "tool-call", id, name, input: { text: name } },
})

const make = (): Info => ({
  name: "echo",
  description: "Echo text",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
  execute: ({ text }) => Effect.succeed({ output: { text }, content: text }),
})

const constant = (text: string): Info => ({
  name: "constant",
  description: "Return text",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({ text: Schema.String }),
  execute: () => Effect.succeed({ output: { text }, content: text }),
})

const transform = (service: Tool.Interface, tools: Readonly<Record<string, Info>>, options?: Tool.Options) =>
  service.transform((editor) =>
    Object.entries(tools).forEach(([name, tool]) => editor.add({ ...tool, name, options: options ?? tool.options })),
  )

describe("Tool", () => {
  it.effect("reads the current editor tools by effective name", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo: make() }, { namespace: "acme" })
      yield* service.transform((editor) => {
        expect(editor.list().map((tool) => tool.id)).toEqual(["acme_echo"])
        expect(editor.get("acme_echo")?.id).toBe("acme_echo")
        expect(editor.get("acme_echo")?.name).toBe("echo")
        expect(editor.get("missing")).toBeUndefined()
      })
    }),
  )

  it.effect("replays mutations on refreshed sources and restores tools on disposal and scope cleanup", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      let text = "original"
      const source = yield* Scope.make()
      yield* service
        .transform((editor) => {
          editor.add({ ...constant(text), name: "echo", options: { namespace: "acme" } })
          editor.add({ ...make(), name: "hidden" })
        })
        .pipe(Scope.provide(source))
      const original = yield* service.snapshot()
      const update = yield* service.transform((editor) => {
        editor.update("missing", () => {
          throw new Error("must not create a tool")
        })
        editor.remove("missing")
        editor.update("acme_echo", (tool) => {
          const execute = tool.execute
          tool.description = "Updated"
          tool.execute = (input, context) =>
            execute(input, context).pipe(
              Effect.map((result) => ({ ...result, output: { text: `${result.output.text} updated` } })),
            )
        })
      })
      const scope = yield* Scope.make()
      yield* service.transform((editor) => editor.remove("hidden")).pipe(Scope.provide(scope))
      expect((yield* executeTool(service, call("acme_echo"))).output).toEqual({ text: "original updated" })

      text = "refreshed"
      yield* service.reload()
      const refreshed = yield* service.snapshot()
      expect(refreshed.definitions[0]?.description).toBe("Updated")
      expect((yield* refreshed.execute(call("acme_echo"))).output).toEqual({ text: "refreshed updated" })
      expect((yield* original.execute(call("acme_echo"))).output).toEqual({ text: "original" })

      yield* update.dispose
      yield* update.dispose
      expect((yield* executeTool(service, call("acme_echo"))).output).toEqual({ text: "refreshed" })
      yield* Scope.close(scope, Exit.void)
      expect((yield* service.snapshot()).definitions.map((tool) => tool.name)).toEqual(["acme_echo", "hidden"])

      yield* service.transform((editor) =>
        editor.update("acme_echo", (tool) => {
          tool.description = "Updated again"
        }),
      )
      yield* Scope.close(source, Exit.void)
      expect((yield* service.snapshot()).definitions.map((tool) => tool.name)).toEqual([])
    }),
  )

  it.effect("updates schemas and executors without renaming tools and applies removal in order", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* service.transform((editor) => {
        editor.add({ ...make(), options: { namespace: "acme.tools" } })
        editor.add({ ...make(), name: "removed", options: {} })
        editor.remove("removed")
        editor.update("removed", () => {
          throw new Error("must not resurrect a tool")
        })
        editor.remove("acme_tools_echo")
        editor.add({ ...make(), options: { namespace: "acme.tools" } })
        editor.update("acme_tools_echo", (tool) => {
          tool.name = "renamed"
          tool.options = { namespace: "other" }
          tool.input = Schema.Struct({ value: Schema.Finite })
          tool.output = Schema.Finite
          tool.execute = ({ value }) => Effect.succeed({ output: value + 1 })
        })
      })
      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["acme_tools_echo"])
      expect(snapshot.definitions[0]?.inputSchema.properties).toEqual({ value: { type: "number" } })
      expect(
        (yield* snapshot.execute({
          ...call("acme_tools_echo"),
          call: {
            type: "tool-call",
            id: "updated",
            name: "acme_tools_echo",
            input: { value: 2 },
          },
        })).output,
      ).toBe(3)
      expect(yield* snapshot.execute(call("acme_tools_echo")).pipe(Effect.flip)).toBeInstanceOf(Tool.Error)
    }),
  )

  it.effect("converts schemas at registration and reuses them in every snapshot", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      let builds = 0
      const portable = {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: (value: unknown) => ({ value }),
          jsonSchema: {
            input: () => {
              builds++
              return { type: "object", properties: { text: { type: "string" } } }
            },
            output: () => ({ type: "string" }),
          },
        },
      } as const
      yield* transform(service, { portable: { ...make(), input: portable } }, {})
      const registered = builds

      const first = yield* service.snapshot()
      const second = yield* service.snapshot()

      expect(builds).toBe(registered)
      expect(second.definitions).toHaveLength(1)
      second.definitions.forEach((item, index) => expect(item).toBe(first.definitions[index]))
    }),
  )

  it.effect("skips invalid updates without dropping the existing definition", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo: make() }, {})
      yield* service.transform((editor) =>
        editor.update("echo", (tool) => {
          Object.assign(tool, { description: undefined })
        }),
      )
      expect((yield* service.snapshot()).definitions[0]?.description).toBe("Echo text")
      expect((yield* executeTool(service, call("echo"))).output).toEqual({ text: "echo" })
    }),
  )

  it.effect("replays empty sources on reload and keeps advertised snapshots", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      let source: Info[] = []
      yield* service.transform((editor) => source.forEach((tool) => editor.add(tool)))
      expect((yield* service.snapshot()).definitions.map((tool) => tool.name)).toEqual([])

      const tool = { ...constant("first"), name: "echo", options: {} }
      source = [tool]
      yield* service.reload()
      const advertised = yield* service.snapshot()
      expect((yield* advertised.execute(call("echo"))).output).toEqual({ text: "first" })

      tool.execute = constant("second").execute
      expect((yield* advertised.execute(call("echo"))).output).toEqual({ text: "first" })
      yield* service.reload()
      expect((yield* executeTool(service, call("echo"))).output).toEqual({ text: "second" })
      expect((yield* advertised.execute(call("echo"))).output).toEqual({ text: "first" })

      source = []
      yield* service.reload()
      expect((yield* service.snapshot()).definitions.map((tool) => tool.name)).toEqual([])
      expect((yield* advertised.execute(call("echo"))).output).toEqual({ text: "first" })
    }),
  )

  it.effect("disposes overlays once and replays remaining transforms in order", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const runs: string[] = []
      yield* service.transform((editor) => {
        runs.push("base")
        editor.add({ ...constant("base"), name: "echo", options: {} })
      })
      const scope = yield* Scope.make()
      const overlay = yield* service
        .transform((editor) => {
          runs.push("overlay")
          editor.add({ ...constant("overlay"), name: "echo", options: {} })
        })
        .pipe(Scope.provide(scope))
      // Each registration outside a batch notifies immediately, and every rebuild replays all transforms.
      expect(runs).toEqual(["base", "base", "overlay"])
      expect((yield* executeTool(service, call("echo"))).output).toEqual({ text: "overlay" })

      yield* overlay.dispose
      expect(runs).toEqual(["base", "base", "overlay", "base"])
      expect((yield* executeTool(service, call("echo"))).output).toEqual({ text: "base" })
      yield* overlay.dispose
      yield* Scope.close(scope, Exit.void)
      expect(runs).toEqual(["base", "base", "overlay", "base"])
    }),
  )

  it.effect("reads pending tools inside a batch and suppresses terminal teardown replay", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const runs: string[] = []
      const scope = yield* Scope.make()
      yield* State.batch(
        Effect.gen(function* () {
          yield* service.transform((editor) => {
            runs.push("base")
            editor.add({ ...constant("base"), name: "echo", options: {} })
          })
          yield* service.transform((editor) => {
            runs.push("overlay")
            editor.add({ ...constant("overlay"), name: "echo", options: {} })
          })
          expect(runs).toEqual([])
          expect((yield* service.snapshot()).definitions.map((tool) => tool.name)).toEqual(["echo"])
          expect(runs).toEqual(["base", "overlay"])
        }).pipe(Scope.provide(scope)),
      )

      expect(runs).toEqual(["base", "overlay"])
      expect((yield* executeTool(service, call("echo"))).output).toEqual({ text: "overlay" })
      yield* State.shutdown(Scope.close(scope, Exit.void))
      expect(runs).toEqual(["base", "overlay"])
    }),
  )

  it.effect("uses the last valid addition on replay and restores earlier transforms on disposal", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo_tool: constant("base") }, {})
      let source = [{ ...constant("overlay"), name: "echo.tool", options: {} }]
      const registration = yield* service.transform((editor) => source.forEach((tool) => editor.add(tool)))
      expect((yield* executeTool(service, call("echo_tool"))).output).toEqual({ text: "overlay" })

      source = [...source, { ...constant("collision"), name: "echo_tool", options: {} }]
      yield* service.reload()
      expect((yield* executeTool(service, call("echo_tool"))).output).toEqual({ text: "collision" })

      yield* registration.dispose
      expect((yield* executeTool(service, call("echo_tool"))).output).toEqual({ text: "base" })
      yield* service.transform((editor) => source.forEach((tool) => editor.add(tool)))

      source = [{ ...constant("invalid"), name: "", options: {} }]
      yield* service.reload()
      expect((yield* executeTool(service, call("echo_tool"))).output).toEqual({ text: "base" })
    }),
  )

  it.effect("logs and skips invalid dotted namespaces", () => {
    const output: unknown[] = []
    const logger = Logger.map(Logger.formatStructured, (entry) => {
      output.push(entry.message)
    })
    return Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo: make() }, { namespace: "slack..admin" })

      expect(output).toEqual([
        [
          "Skipping invalid tool registration",
          { name: "echo", namespace: "slack..admin", error: 'Invalid tool namespace: "slack..admin"' },
        ],
      ])
      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual([])
    }).pipe(Effect.provide(Logger.layer([logger])))
  })

  it.effect("skips invalid and reserved names while letting the last normalized name win", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(
        service,
        {
          before: make(),
          "": make(),
          "echo.tool": constant("first"),
          echo_tool: constant("last"),
          after: make(),
        },
        {},
      )
      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["after", "before", "echo_tool"])
      expect((yield* snapshot.execute(call("before"))).output).toEqual({ text: "before" })
      expect((yield* snapshot.execute(call("after"))).output).toEqual({ text: "after" })
      expect((yield* snapshot.execute(call("echo_tool"))).output).toEqual({ text: "last" })
    }),
  )

  it.effect("executes native tools without requiring letter-leading names or namespace segments", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(
        service,
        { "2d_get_scene": make(), "123": make(), _lookup: make(), "-lookup": make() },
        {},
      )
      yield* transform(service, { "2d_get_scene": make() }, { namespace: "123._private.-tools" })

      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual([
        "-lookup",
        "123",
        "123__private_-tools_2d_get_scene",
        "2d_get_scene",
        "_lookup",
      ])
      for (const name of ["2d_get_scene", "123", "_lookup", "-lookup", "123__private_-tools_2d_get_scene"]) {
        expect((yield* snapshot.execute(call(name))).output).toEqual({ text: name })
      }
    }),
  )

  it.effect("keeps healthy tools when another namespace is invalid", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* service.transform((editor) => {
        editor.namespace({ name: "invalid..namespace", description: "Invalid" })
        editor.add({ ...make(), name: "first", options: {} })
        editor.add({ ...make(), name: "second", options: { namespace: "invalid..namespace" } })
        editor.add({ ...make(), name: "second", options: { namespace: "invalid__namespace" } })
      })

      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["first", "invalid__namespace_second"])
    }),
  )

  it.effect("logs invalid tool definitions without dropping healthy tools", () => {
    const output: unknown[] = []
    const logger = Logger.map(Logger.formatStructured, (entry) => {
      output.push(entry.message)
    })
    return Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* service.transform((editor) => {
        editor.add({ ...make(), name: "healthy", options: {} })
        editor.add({
          name: "phone_type",
          input: Schema.Struct({}),
          execute: () => Effect.succeed({ content: "ok" }),
          options: {},
        } as unknown as Info)
        editor.add({ ...make(), name: "boolean_input", input: true, options: {} } as unknown as Info)
      })

      expect(output).toEqual([
        [
          "Skipping invalid tool registration",
          {
            name: "phone_type",
            namespace: undefined,
            error: expect.stringContaining('Expected string\n  at ["description"]'),
          },
        ],
        [
          "Skipping invalid tool registration",
          {
            name: "boolean_input",
            namespace: undefined,
            error: "Invalid tool definition boolean_input: input must be a schema",
          },
        ],
      ])
      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["healthy"])
      expect((yield* snapshot.execute(call("phone_type")).pipe(Effect.flip)).message).toBe(
        'No tool named "phone_type" is currently available. Please use a tool from the available tool list.',
      )
    }).pipe(Effect.provide(Logger.layer([logger])))
  })

  it.effect("skipped registrations leave existing tools and scoped cleanup intact", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo: constant("original") }, {})
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* service.transform((editor) => {
            editor.add({ ...constant("invalid"), name: "echo", description: undefined } as unknown as Info)
            editor.add({ ...make(), name: "temporary", options: {} })
          })
          const snapshot = yield* service.snapshot()
          expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["echo", "temporary"])
          expect((yield* snapshot.execute(call("echo"))).output).toEqual({ text: "original" })
        }),
      )
      expect((yield* service.snapshot()).definitions.map((tool) => tool.name)).toEqual(["echo"])
    }),
  )

  it.effect("canonicalizes effective definitions and keeps Code Mode last", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const tool = make()
      const capture = (tools: ReadonlyArray<Info>) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* service.transform((editor) => tools.forEach(editor.add))
            return (yield* service.snapshot()).definitions
          }),
        )
      const first = yield* capture([
        { ...tool, name: "zeta", options: {} },
        { ...tool, name: "alpha", options: {} },
        { ...tool, name: "beta", options: { namespace: "alpha" } },
        { ...tool, name: "echo" },
      ])
      const second = yield* capture([
        { ...tool, name: "echo" },
        { ...tool, name: "beta", options: { namespace: "alpha" } },
        { ...tool, name: "alpha", options: {} },
        { ...tool, name: "zeta", options: {} },
      ])

      expect(first).toEqual(second)
      expect(first.map((definition) => definition.name)).toEqual(["alpha", "alpha_beta", "echo", "zeta"])
    }),
  )

  it.effect("snapshots external tools with missing input schemas", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* service.transform((editor) =>
        editor.add({
          ...make(),
          input: undefined,
        } as unknown as Info),
      )
      yield* service.transform((editor) =>
        editor.add({ ...make(), name: "direct", input: null, options: {} } as unknown as Info),
      )

      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["direct", "echo"])
      expect((yield* snapshot.execute(call("direct"))).output).toEqual({ text: "direct" })
    }),
  )

  it.effect("filters disabled tools with edit aliases and ordered wildcard precedence", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { question: make(), bash: make() }, {})
      yield* transform(service, { edit: make(), write: make() }, {permission: "edit" })
      const names = (permissions: Permission.Ruleset) =>
        toolDefinitions(service, permissions).pipe(Effect.map((definitions) => definitions.map((tool) => tool.name)))

      expect(yield* names([{ action: "question", resource: "*", effect: "deny" }])).toEqual([
        "bash",
        "edit",
        "write",
      ])
      expect(
        yield* names([
          { action: "*", resource: "*", effect: "deny" },
          { action: "question", resource: "private", effect: "allow" },
        ]),
      ).toEqual(["question"])
      expect(
        yield* names([
          { action: "question", resource: "private", effect: "allow" },
          { action: "*", resource: "*", effect: "deny" },
        ]),
      ).toEqual([])
      expect(
        yield* names([
          { action: "question", resource: "*", effect: "deny" },
          { action: "question", resource: "private", effect: "deny" },
        ]),
      ).toEqual(["bash", "edit", "write"])
      expect(yield* names([{ action: "edit", resource: "*", effect: "deny" }])).toEqual(["bash", "question"])
    }),
  )

  it.effect("keeps permission options isolated between registrations", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const shared = make()
      yield* transform(service, { first: shared }, {})
      yield* transform(service, { second: shared }, {permission: "edit" })

      expect(
        (yield* toolDefinitions(service, [{ action: "edit", resource: "*", effect: "deny" }])).map((tool) => tool.name),
      ).toEqual(["first"])
    }),
  )

  it.effect("preserves an interrupted registration until its scope closes", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const scope = yield* Scope.make()
      const registered = yield* Deferred.make<void>()
      const fiber = yield* transform(service, { echo: make() }, {}).pipe(
        Effect.andThen(Deferred.succeed(registered, undefined)),
        Effect.andThen(Effect.never),
        Scope.provide(scope),
        Effect.forkChild,
      )
      yield* Deferred.await(registered)
      yield* Fiber.interrupt(fiber)

      expect((yield* toolDefinitions(service)).map((tool) => tool.name)).toEqual(["echo"])
      yield* Scope.close(scope, Exit.void)
      expect((yield* toolDefinitions(service)).map((tool) => tool.name)).toEqual([])
    }),
  )

  it.effect("returns model errors without swallowing interruption or defects", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(
        service,
        {
          failed: {
            name: "failed",
            description: "Failed",
            input: Schema.Struct({}),
            output: Schema.Struct({ ok: Schema.Boolean }),
            execute: () => Effect.fail(new Tool.Error({ message: "Denied" })),
          },
        },
        {},
      )
      expect(
        yield* executeTool(service, {
          sessionID,
          ...identity,
          call: { type: "tool-call", id: "failed", name: "failed", input: {} },
        }),
      ).toEqual({ status: "error", error: { type: "tool.execution", message: "Denied" } })
      expect(
        yield* executeTool(service, {
          sessionID,
          ...identity,
          call: { type: "tool-call", id: "missing", name: "missing", input: {} },
        }),
      ).toEqual({
        status: "error",
        error: {
          type: "tool.execution",
          message: 'No tool named "missing" is currently available. Please use a tool from the available tool list.',
        },
      })

      yield* transform(
        service,
        {
          defect: {
            name: "defect",
            description: "Defect",
            input: Schema.Struct({}),
            output: Schema.Struct({}),
            execute: () => Effect.die("unexpected executor defect"),
          },
        },
        {},
      )
      expect(
        yield* service.snapshot().pipe(
          Effect.flatMap((toolSet) =>
            toolSet.execute({
              sessionID,
              ...identity,
              call: { type: "tool-call", id: "defect", name: "defect", input: {} },
            }),
          ),
          Effect.catchDefect(Effect.succeed),
        ),
      ).toBe("unexpected executor defect")
    }),
  )

  it.effect("lets a tool call another through context.tool.call, with that tool's checks and hooks", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const hooks = yield* PluginHooks.Service
      const before: Array<{ tool: string; id: string }> = []
      yield* hooks.register("tool", "execute.before", (event) =>
        Effect.sync(() => void before.push({ tool: event.tool, id: event.id })),
      )
      yield* transform(service, { echo: make() })
      yield* transform(
        service,
        {
          outer: {
            name: "outer",
            description: "Calls echo",
            input: Schema.Struct({ text: Schema.String }),
            output: Schema.Unknown,
            execute: ({ text }, context) =>
              Effect.gen(function* () {
                const result = yield* context.tool.call("echo", { text: `inner ${text}` })
                const invalid = yield* context.tool
                  .call("echo", { text: 1 })
                  .pipe(Effect.match({ onFailure: (error) => error.message, onSuccess: () => "succeeded" }))
                const missing = yield* context.tool
                  .call("nope", {})
                  .pipe(Effect.match({ onFailure: (error) => error.message, onSuccess: () => "succeeded" }))
                return { output: { result: result.output, invalid, missing } }
              }),
          },
        },
        {},
      )
      const result = yield* executeTool(service, call("outer", "call-outer"))
      expect(result).toMatchObject({
        status: "completed",
        output: {
          result: { text: "inner outer" },
          invalid: expect.stringContaining("text"),
          missing: 'No tool named "nope" is available to this call.',
        },
      })
      expect(before.map((item) => item.tool)).toEqual(["outer", "echo", "echo"])
      // Each nested call gets an ID of its own.
      expect(new Set(before.map((item) => item.id)).size).toBe(3)
    }),
  )

  it.effect("only reaches tools the request offers, by registry ID or Code Mode path", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo: make() }, { namespace: "demo" })
      yield* transform(service, { secret: constant("secret") }, {})
      yield* transform(
        service,
        {
          outer: {
            name: "outer",
            description: "Calls other tools",
            input: Schema.Struct({ text: Schema.String }),
            output: Schema.Unknown,
            execute: (_, context) =>
              Effect.gen(function* () {
                const byID = yield* context.tool.call("demo_echo", { text: "id" })
                const byPath = yield* context.tool.call("demo.echo", { text: "path" })
                const denied = yield* context.tool
                  .call("secret", { text: "x" })
                  .pipe(Effect.match({ onFailure: (error) => error.message, onSuccess: () => "succeeded" }))
                return { output: [byID.output, byPath.output, denied] }
              }),
          },
        },
        {},
      )
      const snapshot = yield* service.snapshot(
        Permission.Policy.fromRules([{ action: "secret", resource: "*", effect: "deny" }]),
      )
      const result = yield* snapshot.execute(call("outer", "call-outer"))
      expect(result.output).toEqual([
        { text: "id" },
        { text: "path" },
        'No tool named "secret" is available to this call.',
      ])
    }),
  )

  it.effect("passes complete call identity to tool execution", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const contexts: Tool.Context[] = []
      yield* transform(
        service,
        {
          context: {
            name: "context",
            description: "Context",
            input: Schema.Struct({}),
            output: Schema.Struct({ ok: Schema.Boolean }),
            execute: (_, context) =>
              Effect.sync(() => contexts.push(context)).pipe(Effect.as({ output: { ok: true } })),
          },
        },
        {},
      )
      yield* executeTool(service, {
        sessionID,
        ...identity,
        call: { type: "tool-call", id: "call-context", name: "context", input: {} },
      })
      expect(contexts).toEqual([
        {
          sessionID,
          ...identity,
          id: Tool.CallID.make("call-context"),
          progress: expect.any(Function),
          tool: { call: expect.any(Function) },
        },
      ])
    }),
  )
  it.effect("lists registered tools by effective name", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(service, { echo: make() }, {})
      yield* transform(service, { count: { ...constant("1"), name: "count" } }, { namespace: "acme" })

      expect((yield* service.list()).map((tool) => [tool.id, tool.name])).toEqual([
        ["echo", "echo"],
        ["acme_count", "count"],
      ])

      yield* service.transform((editor) => editor.remove("echo"))
      expect((yield* service.list()).map((tool) => tool.id)).toEqual(["acme_count"])
    }),
  )
  ;[
    { name: "string", content: "hooked", text: "hooked" },
    { name: "empty string", content: "", text: "" },
    { name: "missing content", content: undefined, text: '{"text":"hooked"}' },
    { name: "empty content array", content: [], text: '{"text":"hooked"}' },
  ].forEach((input) => {
    it.effect(`normalizes ${input.name} after the final tool hook`, () =>
      Effect.gen(function* () {
        const service = yield* Tool.Service
        const hooks = yield* PluginHooks.Service
        yield* transform(service, { echo: make() }, {})
        yield* hooks.register("tool", "execute.after", (event) =>
          Effect.sync(() => {
            if (event.status !== "completed") return
            event.result = {
              output: { text: "hooked" },
              content: input.content,
              metadata: { source: "hook" },
            }
          }),
        )
        const snapshot = yield* service.snapshot()
        expect(yield* snapshot.execute(call("echo"))).toEqual({
          output: { text: "hooked" },
          content: [{ type: "text", text: input.text }],
          metadata: { source: "hook" },
        })
      }),
    )
  })

  it.effect("normalizes non-yieldable errors replaced by an execute.after hook", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const hooks = yield* PluginHooks.Service
      const failing: Tool.Info = {
        name: "boom",
        description: "Always fails",
        input: Schema.Struct({}),
        execute: () => Effect.fail(new Tool.Error({ message: "original", metadata: { code: 1 } })),
      }
      yield* transform(service, { boom: failing }, {})

      const replacements: Array<{
        readonly name: string
        readonly make: (err: Tool.Error) => unknown
        readonly expected: string
        readonly metadata?: Record<string, unknown>
      }> = [
        {
          name: "object spread",
          make: (err) => ({ ...err, message: "redacted" }),
          expected: "redacted",
          metadata: { code: 1 },
        },
        {
          name: "plain Error",
          make: () => new Error("plain failure"),
          expected: "plain failure",
        },
      ]

      for (const item of replacements) {
        const reg = yield* hooks.register("tool", "execute.after", (event) =>
          Effect.sync(() => {
            if (event.status !== "error") return
            ;(event as { error: unknown }).error = item.make(event.error)
          }),
        )
        const snapshot = yield* service.snapshot()
        const failure = yield* Effect.flip(snapshot.execute(call("boom")))
        yield* reg.dispose
        expect(failure).toBeInstanceOf(Tool.Error)
        expect(failure.message).toBe(item.expected)
        if (item.metadata) expect(failure.metadata).toEqual(item.metadata)
      }
    }),
  )

  it.effect("normalizes image tool output once and drops unresizable images", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(
        service,
        {
          snapshot: {
            name: "snapshot",
            description: "Return images",
            input: Schema.Struct({ text: Schema.String }),
            output: Schema.Struct({ text: Schema.String }),
            execute: ({ text }) =>
              Effect.succeed({
                output: { text },
                content: [
                  { type: "file", uri: "data:image/png;base64,aW1hZ2U=", mime: "image/png", name: "frame.png" },
                  {
                    type: "file",
                    uri: "data:image/png;base64,aW1hZ2U=",
                    mime: "image/png",
                    name: "too-large.png",
                  },
                  { type: "file", uri: "data:image/png;base64,aW1hZ2U=", mime: "image/png", name: "corrupt.png" },
                  { type: "text", text },
                ],
              }),
          },
        },
        {},
      )

      const execution = yield* executeTool(service, call("snapshot"))
      expect(execution.content).toEqual([
        {
          type: "file",
          uri: "data:image/jpeg;base64,aW1hZ2Ugbm9ybWFsaXplZA==",
          mime: "image/jpeg",
          name: "frame.png",
        },
        { type: "text", text: "snapshot" },
        { type: "text", text: "[1 image omitted: could not be decoded.]" },
        { type: "text", text: "[1 image omitted: could not be resized below the image size limit.]" },
      ])
    }),
  )

  it.effect("repairs tool image MIME from magic bytes and omits invalid base64 or non-image payloads", () =>
    Effect.gen(function* () {
      const webp = Buffer.from("RIFF\x00\x00\x00\x00WEBP", "latin1").toString("base64")
      const pdf = Buffer.from("%PDF-1.7").toString("base64")
      const service = yield* Tool.Service
      yield* transform(
        service,
        {
          sniff: {
            name: "sniff",
            description: "Return mislabeled images",
            input: Schema.Struct({ text: Schema.String }),
            output: Schema.Struct({ text: Schema.String }),
            execute: ({ text }) =>
              Effect.succeed({
                output: { text },
                content: [
                  {
                    type: "file",
                    uri: `data:image/png;base64,${webp}`,
                    mime: "IMAGE/PNG; charset=binary",
                    name: "passthrough.png",
                  },
                  {
                    type: "file",
                    uri: `data:image/png;base64,${webp}`,
                    mime: "image/png",
                    name: "unavailable.png",
                  },
                  { type: "file", uri: "data:image/png;base64,not!valid", mime: "image/png", name: "bad.png" },
                  { type: "file", uri: `data:image/png;base64,${pdf}`, mime: "image/png", name: "doc.png" },
                ],
              }),
          },
        },
        {},
      )

      const execution = yield* executeTool(service, call("sniff"))
      expect(execution.content).toEqual([
        { type: "file", uri: `data:image/webp;base64,${webp}`, mime: "image/webp", name: "passthrough.png" },
        { type: "file", uri: `data:image/webp;base64,${webp}`, mime: "image/webp", name: "unavailable.png" },
        { type: "text", text: "[2 images omitted: could not be decoded.]" },
      ])
    }),
  )

  it.effect("publishes progress metadata unchanged", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(
        service,
        {
          progressive: {
            name: "progressive",
            description: "Emit image progress",
            input: Schema.Struct({ text: Schema.String }),
            output: Schema.Struct({ text: Schema.String }),
            execute: ({ text }, context) =>
              context.progress({ stage: "capture" }).pipe(Effect.as({ output: { text } })),
          },
        },
        {},
      )

      const updates: Tool.Metadata[] = []
      yield* executeTool(service, {
        ...call("progressive"),
        progress: (update) =>
          Effect.sync(() => {
            updates.push(update)
          }),
      })
      expect(updates).toEqual([{ stage: "capture" }])
    }),
  )

  it.effect("enforces transformed codecs at execution and projection boundaries", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const executed: string[] = []
      const Transformed = Schema.Boolean.pipe(
        Schema.decodeTo(Schema.String, {
          decode: SchemaGetter.transform((value) => (value ? "yes" : "no")),
          encode: SchemaGetter.transform((value) => value === "yes"),
        }),
      )
      yield* transform(
        service,
        {
          transformed: {
            name: "transformed",
            description: "Transform values",
            input: Schema.Struct({ value: Transformed }),
            output: Schema.Struct({ value: Transformed }),
            execute: ({ value }) =>
              Effect.sync(() => executed.push(value)).pipe(Effect.as({ output: { value }, content: String(value) })),
          },
        },
        {},
      )

      // Canonical content observes the decoded domain value; Code Mode observes the encoded value.
      expect(
        yield* executeTool(service, {
          sessionID,
          ...identity,
          call: { type: "tool-call", id: "transformed", name: "transformed", input: { value: true } },
        }),
      ).toEqual({
        status: "completed",
        output: { value: true },
        content: [{ type: "text", text: "yes" }],
      })
      expect(executed).toEqual(["yes"])
      expect(
        yield* executeTool(service, {
          sessionID,
          ...identity,
          call: { type: "tool-call", id: "invalid-input", name: "transformed", input: { value: "yes" } },
        }),
      ).toMatchObject({
        status: "error",
        error: {
          type: "tool.execution",
          message:
            'Invalid arguments for tool "transformed":\n- value: Expected boolean\n\nArguments provided:\n{\n  "value": "yes"\n}\n\nUpdate the arguments and call the tool again.',
        },
      })
      expect(executed).toEqual(["yes"])

      yield* transform(
        service,
        {
          invalid_output: {
            name: "invalid_output",
            description: "Return invalid output",
            input: Schema.Struct({}),
            output: Schema.Struct({
              value: Schema.Boolean.pipe(
                Schema.decodeTo(Schema.String, {
                  decode: SchemaGetter.transform((value) => String(value)),
                  encode: SchemaGetter.transformEffect((value) =>
                    value === "valid"
                      ? Effect.succeed(true)
                      : Effect.fail(new SchemaIssue.InvalidValue({ message: "invalid output" }, value)),
                  ),
                }),
              ),
            }),
            execute: () => Effect.succeed({ output: { value: "invalid" } }),
          },
        },
        {},
      )
      expect(
        yield* executeTool(service, {
          sessionID,
          ...identity,
          call: { type: "tool-call", id: "invalid-output", name: "invalid_output", input: {} },
        }),
      ).toMatchObject({
        status: "error",
        error: { type: "tool.execution", message: expect.stringContaining("invalid value for its output schema") },
      })
    }),
  )

  it.effect("registers, advertises, and executes a Zod tool", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      yield* transform(
        service,
        {
          zod: {
            name: "zod",
            description: "Increment a parsed number",
            input: z.object({ count: z.string().transform(Number) }),
            output: z.object({ count: z.number() }),
            execute: ({ count }) => Effect.succeed({ output: { count: count + 1 } }),
          },
        },
        {},
      )

      const snapshot = yield* service.snapshot()
      expect(snapshot.definitions.find((tool) => tool.name === "zod")?.inputSchema).toMatchObject({
        type: "object",
        properties: { count: { type: "string" } },
        required: ["count"],
      })
      expect(
        yield* snapshot.execute({
          sessionID,
          ...identity,
          call: { type: "tool-call", id: "call-zod", name: "zod", input: { count: "41" } },
        }),
      ).toMatchObject({ output: { count: 42 } })
    }),
  )

  it.effect("executes the tool advertised in a model request", () =>
    Effect.gen(function* () {
      const service = yield* Tool.Service
      const scope = yield* Scope.make()
      yield* transform(service, { echo: constant("advertised") }, {}).pipe(Scope.provide(scope))
      const request = yield* service.snapshot()
      yield* Scope.close(scope, Exit.void)
      yield* transform(service, { echo: constant("replacement") }, {})

      expect((yield* request.execute(call("echo"))).content).toEqual([{ type: "text", text: "advertised" }])
      expect((yield* executeTool(service, call("echo"))).content).toEqual([{ type: "text", text: "replacement" }])
    }),
  )

})
