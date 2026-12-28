import { Context, Effect, Layer } from "effect"
import { Info, Ref, response } from "@zonecode/schema/location"
import { Project } from "./project.js"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { makeLocationNode, tags } from "@zonecode/util/effect/app-node"
import { Workspace } from "./workspace.js"

export * as Location from "./location.js"

export { Info, Ref, response }

export interface Interface extends Info {
  readonly vcs?: Project.Vcs
}

export class Service extends Context.Service<Service, Interface>()("@zonecode/Location") {}

export const node = LayerNode.unbound(Service, tags.values.location)

const layer = (ref: Ref) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const project = yield* Project.Service
      const local = false
      // Location.node builds alongside FileSystem.node, so avoid creating or unarchiving
      // a Project row for a local path that FileSystem.node is about to reject.
      const persist = true
      const resolved = yield* project.resolve(ref.directory, { persist, local, workspaceID: Workspace.ID.make(`zone:${ref.zone}`) })
      return Service.of({
        directory: ref.directory,
        zone: ref.zone,
        project: { id: resolved.id, directory: resolved.directory, canonical: resolved.canonical },
        vcs: resolved.vcs,
      })
    }),
  )

// What every bound Location stands on, whatever its directory.
export const dependencies = [Project.node] as const

export const boundNode = (ref: Ref) =>
  makeLocationNode({
    service: Service,
    layer: layer(ref),
    deps: dependencies,
  })
