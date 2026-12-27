export * as ZoneWorkspace from "./zone.js"

import type { Workspace } from "@zonecode/schema/workspace"
import { Effect } from "effect"
import type { Driver } from "../environment/driver.js"
import { ZoneDaemon } from "../zone/client.js"
import { WorkspaceDriver } from "./driver.js"
import { WorkspaceProvider } from "./provider.js"

export const providerName = "zone"

export interface ZoneProviderOptions {
  /** Override the zone-daemon connection (defaults to `zone_daemon` in `~/.config/zonecode/zonecode.jsonc`). */
  readonly connection?: ZoneDaemon.Connection
  /** Override the zone-daemon configuration read from `zonecode.jsonc`. */
  readonly config?: ZoneDaemon.ZoneDaemonConfig
}

const connectionOf = (options: ZoneProviderOptions): ZoneDaemon.Connection =>
  options.connection ?? ZoneDaemon.connectionFor(options.config)

/** Map a Workspace ID (`wrk_zone_<zone>`) to the zone name. */
export const zoneOf = (workspaceID: Workspace.ID): string => {
  const name = ZoneDaemon.zoneOfWorkspace(workspaceID)
  if (!name) throw new Error(`not a zone workspace: ${workspaceID}`)
  return name
}

const zoneName = (workspaceID: Workspace.ID, binding: WorkspaceProvider.Binding) =>
  typeof binding.zone === "string" && binding.zone.length > 0
    ? binding.zone
    : ZoneDaemon.zoneOfWorkspace(workspaceID)

/**
 * Workspace provider backed by zone-daemon's HTTP API. One zone == one
 * Workspace (`wrk_zone_<zone>`); zone-daemon serves every zone from one URL.
 * The binding records the zone and its root: `{ zone, home }`.
 */
export const make = (providerOptions: ZoneProviderOptions = {}): WorkspaceProvider.Interface => {
  const conn = connectionOf(providerOptions)
  return WorkspaceDriver.toProvider({
    home: ({ workspaceID, binding }) =>
      Effect.sync(() => {
        if (typeof binding.home === "string" && binding.home.length > 0) return binding.home
        const name = zoneName(workspaceID, binding)
        return name ? `/home/${name}` : undefined
      }),
    create: ({ workspaceID }) =>
      Effect.gen(function* () {
        const name = ZoneDaemon.zoneOfWorkspace(workspaceID)
        if (!name)
          return yield* Effect.fail(
            new WorkspaceDriver.Error({ message: `workspace ${workspaceID} is not a zone workspace` }),
          )
        const info = yield* ZoneDaemon.info(name, conn).pipe(
          Effect.mapError((error) => new WorkspaceDriver.Error({ message: `zone ${name}: ${error.message}` })),
        )
        return { binding: { zone: name, home: info.home } }
      }),
    connect: ({ workspaceID, binding }) =>
      Effect.gen(function* () {
        const name = zoneName(workspaceID, binding)
        if (!name)
          return yield* Effect.fail(new WorkspaceDriver.Error({ message: `workspace ${workspaceID} has no zone binding` }))
        yield* ZoneDaemon.info(name, conn).pipe(
          Effect.mapError((error) => new WorkspaceDriver.Error({ message: `zone ${name}: ${error.message}`, cause: error })),
        )
        return ZoneDaemon.driver(name, conn)
      }),
    suspendForIdle: () => Effect.void,
    destroy: () => Effect.void,
  })
}

export const provider = make()

export const registryNode = (providerOptions: ZoneProviderOptions = {}) =>
  WorkspaceProvider.registryNode({ [providerName]: make(providerOptions) })

export type { Driver }
