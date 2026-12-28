import { expect } from "bun:test"
import { Agent } from "@zonecode/core/agent"
import { Integration } from "@zonecode/core/integration"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHost } from "@zonecode/core/plugin/host"
import { AbsolutePath } from "@zonecode/core/schema"
import { WebSearch } from "@zonecode/core/websearch"
import type { Plugin as PluginDefinition } from "@zonecode/plugin/effect"
import { Context, Effect } from "effect"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const agentID = Agent.ID.make("other-agent")
const integrationID = Integration.ID.make("other-integration")
const searchID = WebSearch.ID.make("other-search")

type Input = { readonly zone?: string }
type Read = (
  host: PluginDefinition.Context,
  input: Input,
) => Effect.Effect<{ readonly zone: { readonly zone: string; readonly directory: string }; readonly data: unknown }, unknown>

// Each read names something registered only in the other Location, when its service can hold one.
const reads: Record<string, { readonly read: Read; readonly includes?: string }> = {
  "agent.list": { read: (host, input) => host.agent.list(input), includes: agentID },
  "agent.get": { read: (host, input) => host.agent.get({ ...input, agentID }), includes: agentID },
  "command.list": { read: (host, input) => host.command.list(input), includes: "other-command" },
  "reference.list": { read: (host, input) => host.reference.list(input), includes: "other-reference" },
  "websearch.providers": { read: (host, input) => host.websearch.providers(input), includes: searchID },
  "websearch.query": {
    read: (host, input) => host.websearch.query({ ...input, query: "q", providerID: searchID }),
    includes: "other-result",
  },
}

const setup = Effect.gen(function* () {
  const plugins = yield* Plugin.Service
  const location = yield* Location.Service
  const locations = yield* LocationServiceMap.Service
  const directory = AbsolutePath.make("/home/other")
  const context = yield* locations.contextEffect(Location.Ref.make({ zone: "other", directory }))
  return {
    host: yield* PluginHost.make(plugins, "test"),
    other: yield* PluginHost.make(Context.get(context, Plugin.Service), "test").pipe(Effect.provide(context)),
    own: location.directory,
    requested: { zone: "other" },
  }
})

it.effect("reads from the requested location", () =>
  Effect.gen(function* () {
    const { host, other, own, requested } = yield* setup
    yield* other.agent.transform((editor) => editor.update(agentID, () => {}))
    yield* other.command.transform((editor) => editor.add({ name: "other-command", execute: () => Effect.void }))
    yield* other.integration.transform((editor) => editor.update(integrationID, () => {}))
    yield* other.reference.transform((editor) =>
      editor.add("other-reference", { type: "local", path: "/home/other" }),
    )
    yield* other.websearch.transform((editor) =>
      editor.add({
        id: searchID,
        name: "Other",
        execute: () => Effect.succeed([{ title: "other-result", url: "https://example.com", time: {} }]),
      }),
    )

    for (const [name, { read, includes }] of Object.entries(reads)) {
      const result = yield* read(host, requested)
      expect({ name, directory: result.zone.directory }).toEqual({ name, directory: "/home/other" })
      if (includes) expect(JSON.stringify(result.data), name).toContain(includes)

      // Without a location, the read stays in the plugin's own, where none of these exist.
      const current = yield* read(host, {}).pipe(Effect.option)
      if (current._tag === "None") continue
      expect({ name, directory: current.value.zone.directory }).toEqual({ name, directory: own })
      if (includes) expect(JSON.stringify(current.value.data) ?? "", name).not.toContain(includes)
    }
  }),
)
