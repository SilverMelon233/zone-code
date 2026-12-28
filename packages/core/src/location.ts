import { Context, Effect, Layer } from "effect"
import { Info, Ref, response } from "@zonecode/schema/location"
import { AbsolutePath } from "@zonecode/schema/schema"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { FSUtil } from "@zonecode/util/fs-util"
import path from "node:path"
import { makeLocationNode, tags } from "@zonecode/util/effect/app-node"

export * as Location from "./location.js"

export { Info, Ref, response }

export interface Interface extends Info {
  readonly vcs?: { readonly type: "git" | "hg"; readonly store: AbsolutePath }
}

export class Service extends Context.Service<Service, Interface>()("@zonecode/Location") {}

export const node = LayerNode.unbound(Service, tags.values.location)

const layer = (ref: Ref) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      // Zone workspaces resolve git metadata from the Location directory upward, like any repository checkout.
      const native = yield* fs.up({ targets: [".git", ".hg"], start: ref.directory, mode: "first" }).pipe(
        Effect.map((matches) => matches[0]),
        Effect.orElseSucceed(() => undefined),
      )
      const vcs =
        native && path.basename(native) === ".git"
          ? ({ type: "git", store: AbsolutePath.make(native) } as const)
          : native && path.basename(native) === ".hg"
            ? ({ type: "hg", store: AbsolutePath.make(native) } as const)
            : undefined
      return Service.of({
        directory: ref.directory,
        zone: ref.zone,
        vcs,
      })
    }),
  )

// What every bound Location stands on, whatever its directory.
export const dependencies = [] as const

export const boundNode = (ref: Ref) =>
  makeLocationNode({
    service: Service,
    layer: layer(ref),
    deps: [FSUtil.node],
  })
