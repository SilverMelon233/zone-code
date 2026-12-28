import { Location } from "@zonecode/core/location"
import { WorkspaceConnector } from "@zonecode/core/environment/workspace-connector"
import { makeLocalDriver } from "@zonecode/core/environment/index"
import { ChildProcessSpawner } from "effect/process"
import { CrossSpawnSpawner } from "@zonecode/util/cross-spawn-spawner"
import { Project } from "@zonecode/core/project"
import { AbsolutePath } from "@zonecode/core/schema"
import { Workspace } from "@zonecode/core/workspace"
import { WorkspaceProvider } from "@zonecode/core/workspace/provider"
import { makeGlobalNode } from "@zonecode/util/effect/app-node"
import { Effect, Layer } from "effect"
import { tmpdir } from "./tmpdir"

/** Root directory per temporary workspace ID, so Session.create can verify zone-root containment. */
const tempRoots = new Map<string, string>()
let nextTempWorkspace = 0
export const tempWorkspaceID = () => Workspace.ID.make(`wrk_test_${++nextTempWorkspace}`)
export const tempWorkspaceRoots = Layer.succeed(
  Workspace.Service,
  Workspace.Service.of({
    root: (workspaceID: Workspace.ID) => Effect.succeed(tempRoots.get(workspaceID)),
  } as never),
)

export function location(ref: Location.Ref, input: { projectDirectory?: AbsolutePath; vcs?: Project.Vcs } = {}) {
  const directory = input.projectDirectory ?? ref.directory
  return {
    directory: ref.directory,
    zone: ref.zone,
    project: { id: Project.ID.global, directory, canonical: directory },
    vcs: input.vcs,
  } satisfies Location.Interface
}

export const tempLocationLayer = Layer.unwrap(
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(
    Effect.map((tmp) => {
      const ref = Location.Ref.make({ zone: "test", directory: AbsolutePath.make(tmp.path) })
      return Layer.succeed(Location.Service, Location.Service.of(location(ref)))
    }),
  ),
)

export const tempWorkspaceLocationLayer = Layer.unwrap(
  Effect.acquireRelease(
    Effect.promise(() => tmpdir()),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  ).pipe(
    Effect.map((tmp) => {
      const workspaceID = tempWorkspaceID()
      tempRoots.set(workspaceID, tmp.path)
      const ref = Location.Ref.make({ zone: "test", directory: AbsolutePath.make(tmp.path) })
      return Layer.merge(
        Layer.succeed(Location.Service, Location.Service.of(location(ref))),
        tempWorkspaceRoots,
      )
    }),
  ),
)


/** In-memory local workspace connector for tests using tempLocationLayer/tempWorkspaceLocationLayer. */
export const localWorkspaceConnector = WorkspaceConnector.node.replace(
  makeGlobalNode({
    service: WorkspaceConnector.Service,
    layer: Layer.effect(
      WorkspaceConnector.Service,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        return WorkspaceConnector.Service.of({
          connect: () => Effect.succeed(makeLocalDriver(spawner)),
          connected: () => Effect.succeed(true),
        })
      }),
    ),
    deps: [CrossSpawnSpawner.node],
  }),
)


/** Workspace service for server tests: every wrk_zone_<name> workspace is already bound at /home/<name>. */
const workspaceZoneName = (workspaceID: string) =>
  workspaceID.startsWith("zone:")
    ? workspaceID.slice("zone:".length)
    : workspaceID.startsWith("wrk_zone_")
      ? workspaceID.slice("wrk_zone_".length)
      : undefined
export const memoryWorkspaceService = Workspace.Service.of({
  root: (workspaceID: string) => {
    const name = workspaceZoneName(workspaceID)
    return Effect.succeed(name ? `/home/${name}` : undefined)
  },
  create: (input: { readonly id?: Workspace.ID }) => Effect.succeed(input.id ?? Workspace.ID.create()),
  provision: (workspaceID: string) => {
    const name = workspaceZoneName(workspaceID) ?? "test"
    return Effect.succeed({
      id: workspaceID,
      provider: "zone",
      binding: { zone: name, home: `/home/${name}` },
      createdAt: 0,
      lastUsedAt: 0,
    })
  },
  attach: () => Effect.die("unused"),
  connect: () => Effect.die("unused"),
  exists: (workspaceID: string) => Effect.succeed(workspaceZoneName(workspaceID) !== undefined),
  connected: () => Effect.succeed(true),
  suspendIdle: () => Effect.void,
  destroy: () => Effect.succeed({ destroyed: false }),
  list: () => Effect.succeed([]),
  get: () => Effect.die("unused"),
  update: () => Effect.die("unused"),
  open: () => Effect.die("unused"),
  close: () => Effect.die("unused"),
} as never)

export const memoryWorkspaceNode = Workspace.node.replace(
  makeGlobalNode({
    service: Workspace.Service,
    layer: Layer.succeed(Workspace.Service, memoryWorkspaceService),
    deps: [],
  }),
)

/** WorkspaceProvider registry with an in-memory zone provider so Session.create can claim zones in tests. */
export const memoryWorkspaceProviderNode = WorkspaceProvider.node.replace(
  makeGlobalNode({
    service: WorkspaceProvider.RegistryService,
    layer: Layer.succeed(
      WorkspaceProvider.RegistryService,
      WorkspaceProvider.registry({
        zone: WorkspaceProvider.define({
          create: ({ workspaceID }) => {
            const name = workspaceZoneName(workspaceID) ?? "test"
            return Effect.succeed({ binding: { zone: name, home: `/home/${name}` } })
          },
          connect: () => Effect.die("unused"),
          suspendForIdle: () => Effect.void,
          destroy: () => Effect.void,
        }),
      }),
    ),
    deps: [],
  }),
)
