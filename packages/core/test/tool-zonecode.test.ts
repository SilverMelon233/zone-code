import { expect } from "bun:test"
import { Environment } from "@zonecode/core/environment/index"
import { Location } from "@zonecode/core/location"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHooks } from "@zonecode/core/plugin/hooks"
import { PluginHost } from "@zonecode/core/plugin/host"
import { Project } from "@zonecode/core/project"
import { Provider } from "@zonecode/core/provider"
import { AbsolutePath } from "@zonecode/core/schema"
import { Session } from "@zonecode/core/session"
import { Tool } from "@zonecode/core/tool"
import { ZoneCodeTools } from "@zonecode/core/tool/plugin/zonecode"
import { Workspace } from "@zonecode/core/workspace"
import { Model } from "@zonecode/schema/model"
import { Effect, Layer } from "effect"
import { testEffect } from "./lib/effect"
import { executeTool, toolIdentity } from "./lib/tool"
import { makePluginTestLayer, PluginTestLayer } from "./plugin/fixture"


const it = testEffect(PluginTestLayer)

const alpha = { id: "test/alpha", name: "Alpha", released: 300, variants: ["fast"], cost: [], status: "beta" }
const beta = { id: "other/beta", name: "Beta", released: 200, variants: [], cost: [], status: "active" }
const gamma = { id: "other/gamma", name: "Gamma Flash", released: 100, variants: [], cost: [], status: "active" }
const gammaFree = { ...gamma, id: "other/gamma-free", name: "Gamma Flash Free" }
const gammaOld = {
  id: "other/gamma-old",
  name: "Gamma Flash Old",
  released: 50,
  variants: [],
  cost: [],
  status: "active",
}

it.effect("groups available models by provider with paging", () =>
  Effect.gen(function* () {
    const catalog = yield* Provider.Service
    const plugins = yield* Plugin.Service
    const sessions = yield* Session.Service
    const pluginHost = yield* PluginHost.make(plugins, "test")
    yield* catalog.transform((editor) => {
      editor.update(Provider.ID.make("other"), (provider) => {
        provider.name = "Other Provider"
      })
      editor.models.update(Provider.ID.make("test"), Model.ID.make("alpha"), (model) => {
        model.name = "Alpha"
        model.time.released = 300
        model.variants = [{ id: Model.VariantID.make("fast") }]
        model.status = "beta"
      })
      editor.models.update(Provider.ID.make("other"), Model.ID.make("beta"), (model) => {
        model.name = "Beta"
        model.time.released = 200
      })
      editor.models.update(Provider.ID.make("other"), Model.ID.make("gamma"), (model) => {
        model.name = "Gamma Flash"
        model.time.released = 100
        model.family = Model.Family.make("gamma")
      })
      // Same family and release day as gamma, like a free and a paid offering of one model.
      editor.models.update(Provider.ID.make("other"), Model.ID.make("gamma-free"), (model) => {
        model.name = "Gamma Flash Free"
        model.time.released = 100
        model.family = Model.Family.make("gamma")
      })
      editor.models.update(Provider.ID.make("other"), Model.ID.make("gamma-old"), (model) => {
        model.name = "Gamma Flash Old"
        model.time.released = 50
        model.family = Model.Family.make("gamma")
      })
      editor.models.update(Provider.ID.make("other"), Model.ID.make("disabled"), (model) => {
        model.time.released = 400
        model.enabled = false
      })
    })
    yield* ZoneCodeTools.Plugin.effect(pluginHost)
    // The caller runs on `test`, which sorts first despite `other` coming earlier alphabetically.
    const session = yield* sessions.create({
      zone: "test",
      model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("alpha") }),
    })
    const registry = yield* Tool.Service
    const run = (input: Record<string, unknown>) =>
      executeTool(registry, {
        sessionID: session.id,
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: `call-${JSON.stringify(input)}`,
          name: "zonecode_models",
          input,
        },
      }).pipe(Effect.map((result) => JSON.parse(result.content?.[0]?.type === "text" ? result.content[0].text : "")))

    // Grouped by provider, newest first within each, disabled models excluded.
    expect(yield* run({})).toEqual({
      providers: [
        { id: "test", name: "test", models: [alpha] },
        { id: "other", name: "Other Provider", models: [beta, gamma, gammaFree] },
      ],
      total: 4,
      next: null,
    })

    // Paging slices the ordered list, so a page can end inside a provider group.
    expect(yield* run({ limit: 2 })).toEqual({
      providers: [
        { id: "test", name: "test", models: [alpha] },
        { id: "other", name: "Other Provider", models: [beta] },
      ],
      total: 4,
      next: 2,
    })
    expect(yield* run({ limit: 2, offset: 2 })).toEqual({
      providers: [{ id: "other", name: "Other Provider", models: [gamma, gammaFree] }],
      total: 4,
      next: null,
    })

    expect(yield* run({ provider: "other provider" })).toMatchObject({ total: 3, providers: [{ id: "other" }] })
    expect(yield* run({ provider: "test" })).toEqual({
      providers: [{ id: "test", name: "test", models: [alpha] }],
      total: 1,
      next: null,
    })

    // Every word of the query must appear somewhere in the reference or display name, ignoring case.
    expect(yield* run({ query: "GAMMA" })).toEqual({
      providers: [{ id: "other", name: "Other Provider", models: [gamma, gammaFree, gammaOld] }],
      total: 3,
      next: null,
    })
    expect(yield* run({ query: "test/" })).toMatchObject({ total: 1, providers: [{ id: "test" }] })
    expect(yield* run({ query: "other flash" })).toMatchObject({
      total: 3,
      providers: [{ models: [gamma, gammaFree, gammaOld] }],
    })
    expect(yield* run({ query: "gamma beta" })).toEqual({ providers: [], total: 0, next: null })

    // Browsing hides older versions of a family unless `all` is set; same-day siblings stay. Searches list every match.
    expect(yield* run({ all: true })).toMatchObject({
      total: 5,
      providers: [{ id: "test" }, { id: "other", models: [beta, gamma, gammaFree, gammaOld] }],
    })
    expect(yield* run({ query: "old" })).toMatchObject({ total: 1, providers: [{ models: [gammaOld] }] })
    expect(yield* run({ provider: "other", query: "alpha" })).toEqual({ providers: [], total: 0, next: null })
  }),
)

const confinedID = Workspace.ID.make("wrk_zonecode_tools")
const confinedDirectory = AbsolutePath.make("/workspace")
const confined = testEffect(
  makePluginTestLayer(undefined, undefined, [
    Location.node.replace(
      Layer.succeed(
        Location.Service,
        Location.Service.of({
          zone: "confined",
          directory: confinedDirectory,
          project: {
            id: Project.ID.global,
            directory: confinedDirectory,
            canonical: confinedDirectory,
          },
        }),
      ),
    ),
    Environment.node.replace(
      Layer.succeed(Environment.Service, Environment.workspace(confinedID, Environment.makeMemoryDriver())),
    ),
  ]),
)

confined.effect("withholds session moves and worktrees from a confined workspace environment", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const hooks = yield* PluginHooks.Service
    const model = Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("alpha") })
    yield* ZoneCodeTools.Plugin.effect(yield* PluginHost.make(plugins, "test"))

    const snapshot = yield* (yield* Tool.Service).snapshot()
    const paths = snapshot.definitions.map((entry) => entry.name)
    expect(paths).toContain("zonecode_session_rename")
    expect(paths).toContain("zonecode_models")
    expect(paths).not.toContain("zonecode_session_move")
    expect(paths).not.toContain("zonecode_worktree_create")
    expect(paths).not.toContain("zonecode_worktree_list")
    expect(paths).not.toContain("zonecode_worktree_remove")

    // The worktree hint names tools this environment does not register.
    const event = yield* hooks.trigger("session", "context", {
      sessionID: Session.ID.make("ses_zonecode_confined"),
      agent: toolIdentity.agent,
      model,
      system: [],
      messages: [],
      tools: { zonecode_session_move: { description: "move", input: {} } },
      options: {},
    })
    expect(event.system).toEqual([])
  }),
)

it.effect("refuses to move a session that belongs to a workspace environment", () =>
  Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const sessions = yield* Session.Service
    const location = yield* Location.Service
    yield* ZoneCodeTools.Plugin.effect(yield* PluginHost.make(plugins, "test"))
    const caller = yield* sessions.create({ zone: "test" })
    const sandboxed = yield* sessions.create({
      zone: "confined",
    })
    const registry = yield* Tool.Service

    // A local caller may still name a workspace session, and moving it would strip its confinement.
    expect(
      yield* executeTool(registry, {
        sessionID: caller.id,
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-move-workspace-session",
          name: "zonecode_session_move",
          input: { sessionID: sandboxed.id, directory: location.directory },
        },
      }),
    ).toMatchObject({
      status: "error",
      error: { message: expect.stringContaining(`Unable to move session ${sandboxed.id}: a session in a workspace environment cannot change directories.`) },
    })
    expect((yield* sessions.get(sandboxed.id)).zone.zone).toBe("confined")
  }),
)
