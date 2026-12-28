import { expect } from "bun:test"
import { Clock, Deferred, Effect, Fiber, Logger, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Command } from "@zonecode/core/command"
import { Bus } from "@zonecode/core/bus"
import { Credential } from "@zonecode/core/credential"
import { Integration } from "@zonecode/core/integration"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHost } from "@zonecode/core/plugin/host"
import { Rpc } from "@zonecode/core/rpc"
import { Event } from "@zonecode/schema/config"
import { Session } from "@zonecode/core/session"
import { SessionSchema } from "@zonecode/core/session/schema"
import { fromPromise } from "@zonecode/plugin/promise/adapter"
import { testEffect } from "./lib/effect"
import { PluginTestLayer } from "./plugin/fixture"

const it = testEffect(PluginTestLayer)

for (const scenario of [
  {
    name: "starts only the appended plugin",
    before: ["a", "b"],
    after: ["a", "b", "c"],
    expected: ["start:c:1"],
  },
  {
    name: "restarts the suffix after an insertion",
    before: ["a", "b", "c"],
    after: ["a", "x", "b", "c"],
    expected: ["stop:c:1", "stop:b:1", "start:x:1", "start:b:1", "start:c:1"],
  },
  {
    name: "restarts the suffix after a revision changes",
    before: ["a", "b", "c"],
    after: ["a", "b", "c"],
    updated: "b",
    expected: ["stop:c:1", "stop:b:1", "start:b:2", "start:c:1"],
  },
  {
    name: "stops only the removed trailing plugin",
    before: ["a", "b", "c"],
    after: ["a", "b"],
    expected: ["stop:c:1"],
  },
]) {
  it.effect(scenario.name, () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const events: string[] = []
      const plugin = (id: string, revision = "1"): Plugin.Generation => ({
        id,
        revision,
        effect: () =>
          Effect.gen(function* () {
            events.push(`start:${id}:${revision}`)
            yield* Effect.addFinalizer(() => Effect.sync(() => events.push(`stop:${id}:${revision}`)))
          }),
      })

      yield* plugins.activate(scenario.before.map((id) => plugin(id)))
      events.length = 0
      yield* plugins.activate(scenario.after.map((id) => plugin(id, id === scenario.updated ? "2" : "1")))

      expect(events).toEqual(scenario.expected)
    }),
  )
}

it.effect("does not restart an unchanged generation", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    let loads = 0
    const plugin = {
      id: "metadata",
      revision: "1",
      effect: () => Effect.sync(() => loads++),
    }

    yield* plugins.activate([plugin])
    yield* plugins.activate([plugin])

    expect(loads).toBe(1)
  }),
)

it.effect("unloading a plugin removes its commands and runs cleanup", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    let cleaned = false
    yield* plugins.activate([
      {
        id: "greeting",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                cleaned = true
              }),
            )
            yield* ctx.command.transform((editor) => editor.add({ name: "greet", execute: () => Effect.void }))
          }),
      },
    ])
    expect(yield* commands.get("greet")).toBeDefined()
    expect(cleaned).toBe(false)

    yield* plugins.activate([])

    expect(yield* commands.get("greet")).toBeUndefined()
    expect(cleaned).toBe(true)
  }),
)

it.effect("reports a failed plugin without blocking a healthy plugin", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    yield* plugins.activate([
      { id: "broken", revision: "1", effect: () => Effect.die(new Error("Setup failed")) },
      {
        id: "greeting",
        revision: "1",
        effect: (ctx) =>
          ctx.command
            .transform((editor) => editor.add({ name: "greet", execute: () => Effect.void }))
            .pipe(Effect.asVoid),
      },
    ])

    expect(yield* commands.get("greet")).toBeDefined()
  }),
)

it.effect("disables a plugin whose transform fails after setup without publishing its partial edits", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    const integrations = yield* Integration.Service
    let cleaned = false
    yield* plugins.activate([
      {
        id: "before",
        revision: "1",
        effect: (ctx) =>
          ctx.command
            .transform((editor) => editor.add({ name: "shared", description: "original", execute: () => Effect.void }))
            .pipe(Effect.asVoid),
      },
      {
        id: "broken",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() => Effect.sync(() => void (cleaned = true)))
            yield* ctx.integration.transform((editor) => editor.update("broken", (entry) => (entry.name = "Broken")))
            yield* ctx.command.transform((editor) => {
              editor.add({ name: "shared", description: "partial", execute: () => Effect.void })
              throw new Error("replay failed")
            })
          }),
      },
      {
        id: "after",
        revision: "1",
        effect: (ctx) =>
          ctx.command
            .transform((editor) => editor.add({ name: "healthy", execute: () => Effect.void }))
            .pipe(Effect.asVoid),
      },
    ])

    yield* plugins.awaitActivation
    expect(cleaned).toBe(true)
    expect(yield* commands.get("shared")).toMatchObject({ description: "original" })
    expect(yield* commands.get("healthy")).toBeDefined()
    expect(yield* integrations.get(Integration.ID.make("broken"))).toBeUndefined()
  }),
)

it.effect("attributes replay failure to the broken plugin rather than a later plugin reading the registry", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    yield* plugins.activate([
      {
        id: "broken-plugin",
        revision: "1",
        effect: (ctx) =>
          ctx.command
            .transform(() => {
              throw new Error("plugin failed")
            })
            .pipe(Effect.asVoid),
      },
      {
        id: "reader",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            yield* ctx.command.list().pipe(Effect.orDie)
            yield* ctx.command.transform((editor) => editor.add({ name: "reader", execute: () => Effect.void }))
          }),
      },
    ])
    yield* plugins.awaitActivation
    expect(yield* commands.get("reader")).toBeDefined()
  }),
)

it.effect("does not let asynchronous plugin cleanup block recovered registry readiness", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    const cleaned = yield* Deferred.make<void>()
    yield* plugins.activate([
      {
        id: "async-cleanup",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            yield* ctx.command.transform(() => {
              throw new Error("failed")
            })
            yield* Effect.addFinalizer(() =>
              plugins.awaitActivation.pipe(Effect.andThen(Deferred.succeed(cleaned, undefined))),
            )
          }),
      },
      {
        id: "healthy",
        revision: "1",
        effect: (ctx) =>
          ctx.command
            .transform((editor) => editor.add({ name: "healthy", execute: () => Effect.void }))
            .pipe(Effect.asVoid),
      },
    ])
    yield* plugins.awaitActivation
    yield* Deferred.await(cleaned)
    expect(yield* commands.get("healthy")).toBeDefined()
  }),
)

it.live("retains Promise plugin groups for later registrations and ignores a disabled group's attempts", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    let register = async () => {}
    const definition = fromPromise({
      id: "promise-plugin",
      setup(ctx) {
        register = async () => {
          await ctx.command.transform((editor) => {
            editor.add({ name: "late", execute: async () => {} })
            throw new Error("late Promise failure")
          })
        }
      },
    })
    yield* plugins.activate([{ ...definition, revision: "1" }])
    yield* Effect.promise(register)
    yield* plugins.awaitActivation
    expect(yield* commands.get("late")).toBeUndefined()
    yield* Effect.promise(register)
    expect(yield* commands.get("late")).toBeUndefined()
  }),
)

it.effect("normalizes Promise plugin API inputs through JSON", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const created: boolean[] = []
    yield* plugins.activate([
      {
        ...fromPromise({
          id: "promise-input",
          async setup(ctx) {
            await ctx.session.create({ title: "Promise session", agent: undefined, zone: "workspace" })
            created.push(true)
          },
        }),
        revision: "1",
      },
    ])
    yield* plugins.awaitActivation

    expect(created).toEqual([true])
  }),
)

it.effect("creates child sessions from a plugin at the parent's location", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const sessions = yield* Session.Service
    const created = yield* Deferred.make<{ parentID: SessionSchema.ID; childID: SessionSchema.ID }>()
    yield* plugins.activate([
      {
        id: "child-session",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            const parent = yield* ctx.session
              .create({ title: "Parent", metadata: { source: "parent" }, zone: "workspace" })
              .pipe(Effect.orDie)
            const child = yield* ctx.session.create({ parentID: parent.id, title: "Child", zone: "workspace" }).pipe(Effect.orDie)
            yield* Deferred.succeed(created, { parentID: parent.id, childID: child.id })
          }),
      },
    ])
    yield* plugins.awaitActivation
    const ids = yield* Deferred.await(created)
    const parent = yield* sessions.get(ids.parentID)
    const child = yield* sessions.get(ids.childID)

    expect(child).toMatchObject({ parentID: parent.id, zone: parent.zone, metadata: parent.metadata })
  }),
)

it.effect("reloading a plugin replaces its command implementation", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const commands = yield* Command.Service
    const output: string[] = []
    const load = (revision: string, text: string) =>
      plugins.activate([
        {
          id: "greeting",
          revision,
          effect: (ctx) =>
            ctx.command
              .transform((editor) =>
                editor.add({
                  name: "greet",
                  execute: () =>
                    Effect.sync(() => {
                      output.push(text)
                    }),
                }),
              )
              .pipe(Effect.asVoid),
        },
      ])
    const request = {
      name: "greet",
      invocation: { sessionID: SessionSchema.ID.make("ses_plugin"), prompt: { text: "" }, delivery: "steer" as const },
    }

    yield* load("1", "before")
    yield* commands.execute(request)
    expect(output).toEqual(["before"])

    yield* load("2", "after")
    yield* commands.execute(request)
    expect(output).toEqual(["before", "after"])
  }),
)

it.effect("refreshes expired OAuth credentials through the context during activation", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const credentials = yield* Credential.Service
    const integrations = yield* Integration.Service
    const clock = yield* Clock.Clock
    const integrationID = Integration.ID.make("refresh-fixture")
    const methodID = Integration.MethodID.make("oauth")
    const expired = Credential.OAuth.make({
      type: "oauth",
      methodID,
      access: "expired-access",
      refresh: "fixture-refresh",
      expires: (yield* Clock.currentTimeMillis) + 60_000,
    })
    const stored = yield* credentials.create({ integrationID, label: "Fixture", value: expired })
    yield* TestClock.adjust("2 minutes")
    const refreshed = Credential.OAuth.make({
      ...expired,
      access: "fresh-access",
      refresh: "rotated-refresh",
      expires: (yield* Clock.currentTimeMillis) + 3_600_000,
    })
    const refreshes: Credential.OAuth[] = []
    const resolved: Array<Credential.Value | undefined> = []

    yield* plugins.activate([
      {
        id: "oauth-refresh",
        revision: "1",
        effect: (ctx) =>
          Effect.gen(function* () {
            yield* ctx.integration.transform((editor) =>
              editor.method.update({
                integrationID,
                method: { id: methodID, type: "oauth", label: "Fixture" },
                authorize: () => Effect.die("unexpected authorization"),
                refresh: (value) =>
                  Effect.sync(() => {
                    refreshes.push(value)
                    return refreshed
                  }),
              }),
            )
            // The method registered above must be readable before the activation batch ends.
            const connection = yield* ctx.integration.connection.active(integrationID)
            if (!connection) return yield* Effect.die("fixture connection not found")
            resolved.push(yield* ctx.integration.connection.resolve(connection).pipe(Effect.orDie))
          }).pipe(
            // Plugin activation isolates ambient services, including the test clock.
            Effect.provideService(Clock.Clock, clock),
          ),
      },
    ])

    expect(resolved).toEqual([refreshed])
    expect((yield* credentials.get(stored.id))?.value).toEqual(refreshed)
    expect(
      yield* integrations.connection.resolve({
        type: "credential",
        method: "oauth",
        id: stored.id,
        label: stored.label,
      }),
    ).toEqual(refreshed)
    expect(refreshes).toEqual([expired])
  }),
)

it.effect("activates a saved credential through the context", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const credentials = yield* Credential.Service
    const integrations = yield* Integration.Service
    const integrationID = Integration.ID.make("activate-fixture")
    const first = yield* credentials.create({
      integrationID,
      label: "First",
      value: Credential.Key.make({ type: "key", key: "first" }),
    })
    yield* credentials.create({
      integrationID,
      label: "Second",
      value: Credential.Key.make({ type: "key", key: "second" }),
    })
    expect(yield* integrations.connection.active(integrationID)).toMatchObject({ label: "Second" })

    yield* plugins.activate([
      {
        ...fromPromise({
          id: "activate-credential",
          async setup(ctx) {
            await ctx.credential.activate({ credentialID: first.id })
          },
        }),
        revision: "1",
      },
    ])
    yield* plugins.awaitActivation

    expect(yield* integrations.connection.active(integrationID)).toMatchObject({ id: first.id, label: "First" })
  }),
)

it.effect("a rejected Promise plugin OAuth authorize or refresh fails with its authorization error", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const credentials = yield* Credential.Service
    const integrations = yield* Integration.Service
    const integrationID = Integration.ID.make("promise-oauth-reject")
    const methodID = Integration.MethodID.make("oauth")
    const expired = Credential.OAuth.make({
      type: "oauth",
      methodID,
      access: "expired-access",
      refresh: "fixture-refresh",
      expires: (yield* Clock.currentTimeMillis) + 60_000,
    })
    const stored = yield* credentials.create({ integrationID, label: "Fixture", value: expired })
    yield* TestClock.adjust("2 minutes")

    yield* plugins.activate([
      {
        ...fromPromise({
          id: "promise-oauth-reject",
          async setup(ctx) {
            await ctx.integration.transform((editor) => {
              editor.method.update({
                integrationID,
                method: { id: methodID, type: "oauth", label: "Fixture" },
                authorize: () => Promise.reject(new Error("Invalid login")),
                refresh: () => Promise.reject(new Error("Refresh rejected")),
              })
            })
          },
        }),
        revision: "1",
      },
    ])
    yield* plugins.awaitActivation

    const connect = yield* integrations.oauth.connect({ integrationID, methodID }).pipe(Effect.flip)
    expect(connect).toBeInstanceOf(Integration.AuthorizationError)
    expect(connect.cause).toMatchObject({ message: "Invalid login" })

    const resolve = yield* integrations.connection
      .resolve({ type: "credential", method: "oauth", id: stored.id, label: stored.label })
      .pipe(Effect.flip)
    expect(resolve).toBeInstanceOf(Integration.AuthorizationError)
    expect(resolve.cause).toMatchObject({ message: "Refresh rejected" })
  }),
)

it.effect("host event subscriptions deliver requested rpc types and ignore unknown types", () =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    const fiber = yield* host.event
      // @ts-expect-error untyped JavaScript plugins can still pass unknown type names
      .subscribe({ types: ["rpc.test.ping", "test.unknown"] })
      .pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped({ startImmediately: true }))

    yield* bus.publish(Event.Updated, {})
    yield* bus.publish(Rpc.eventDefinition("rpc.test.ping"), { value: 1 })

    expect(Array.from(yield* Fiber.join(fiber)).map((event) => [event.type, event.data])).toEqual([
      ["rpc.test.ping", { value: 1 }],
    ])
  }),
)

it.effect("unknown event type warnings name the subscribing plugin", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const warnings: unknown[] = []
    yield* plugins.activate([
      {
        id: "probe",
        revision: "1",
        effect: (ctx) =>
          ctx.event
            // @ts-expect-error untyped JavaScript plugins can still pass unknown type names
            .subscribe({ types: ["test.unknown"] })
            .pipe(
              Stream.runDrain,
              Effect.forkScoped({ startImmediately: true }),
              Effect.provide(
                Logger.layer([
                  Logger.make((entry) => {
                    if (entry.logLevel === "Warn") warnings.push(entry.message)
                  }),
                ]),
              ),
            ),
      },
    ])

    expect(warnings).toEqual([["ignoring unknown event types", { pluginID: "probe", types: ["test.unknown"] }]])
  }),
)
