import type { FileSystem } from "@zonecode/core/filesystem"
import { Bus } from "@zonecode/core/bus"
import { Image } from "@zonecode/core/image"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { makeLocationServiceMap } from "./location-service-map"
import type { LocationServices } from "@zonecode/core/location-services"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHooks } from "@zonecode/core/plugin/hooks"
import { Skill } from "@zonecode/core/skill"
import type { Location } from "@zonecode/schema/location"
import { makeGlobalNode } from "@zonecode/util/effect/app-node"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Effect, Layer } from "effect"

// Plain-prompt unit fixtures use virtual directories.
export const promptLocationNode = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      return yield* makeLocationServiceMap(
        (_ref: Location.Ref) =>
          LayerNode.compile(LayerNode.group([PluginHooks.node, Image.node, Skill.node, Plugin.node]), {
            replacements: [
              Bus.node.replace(Layer.succeed(Bus.Service, bus)),
              Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
            ],
          }) as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
      )
    }),
  ),
  deps: [Bus.node],
})
