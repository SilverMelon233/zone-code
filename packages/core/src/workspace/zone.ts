export * as ZoneWorkspace from "./zone.js"

import { Effect } from "effect"
import { EnvironmentDriver } from "../environment/driver.js"
import type { Driver } from "../environment/driver.js"
import type { Files } from "../environment/files.js"
import type { Workspace } from "@zonecode/schema/workspace"
import { WorkspaceDriver } from "./driver.js"
import { WorkspaceProvider } from "./provider.js"
import { Zone } from "../zone/client.js"

export const providerName = "zone"

export interface ZoneProviderOptions {
  readonly socket?: string
}

const socketOf = (options: ZoneProviderOptions) => options.socket ?? Zone.defaultSocket

/** Map a Workspace ID (`wrk_zone_<zone>`) to the zone name. */
export const zoneOf = (workspaceID: Workspace.ID): string => {
  const name = Zone.zoneOfWorkspace(workspaceID)
  if (!name) throw new Error(`not a zone workspace: ${workspaceID}`)
  return name
}

/**
 * Static defaults known before connecting. The home directory is per zone, so
 * it is provided by the driver's options at connect time; shell/path/rg are
 * uniform for every zone.
 */
export const options: EnvironmentDriver.DriverOptions = {
  shell: "sh",
}

const zoneDriver = (zone: string, socket: string): Driver => {
  const spawner = Zone.spawner(zone, socket)
  const overrides = Zone.files(zone, socket) as Partial<Files>
  return {
    spawner,
    overrides,
    spawnToFile: (input) =>
      Zone.spawnToFile(zone, { ...input, env: { ...input.env } }, socket).pipe(
        Effect.tapError((error) => Effect.sync(() => console.error("zone spawnToFile failed:", JSON.stringify(error)))),
        Effect.map((spawned) => ({
        pid: spawned.pid,
        exit: spawned.exit.pipe(
          Effect.map((exit) => ({
            code: exit.code,
            ...(exit.signal ? { signal: exit.signal } : {}),
            ...(exit.outputError ? { outputError: exit.outputError } : {}),
          })),
        ),
        kill: spawned.kill,
      })),
      ),
    options: {
      shell: "sh",
      home: Effect.succeed(`/home/${zone}`),
      rg: Effect.succeed("rg"),
    },
  }
}

/**
 * Workspace provider for easy-agent-zones. One zone == one Workspace
 * (`wrk_zone_<name>`); provider create verifies the zone exists on the daemon,
 * connect returns a driver whose spawner/files/PTY-free execution all run
 * through zone-daemon (`__zone-exec`: netns + uid + Landlock + cgroup).
 */
export const make = (providerOptions: ZoneProviderOptions = {}): WorkspaceProvider.Interface => {
  const socket = socketOf(providerOptions)
  return WorkspaceDriver.toProvider({
    options,
    home: ({ workspaceID, binding }) =>
      Effect.sync(() => {
        const zone = typeof binding.zone === "string" && binding.zone.length > 0 ? binding.zone : Zone.zoneOfWorkspace(workspaceID)
        return zone ? `/home/${zone}` : undefined
      }),
    create: ({ workspaceID }) =>
      Effect.gen(function* () {
        const zone = Zone.zoneOfWorkspace(workspaceID)
        if (!zone)
          return yield* Effect.fail(
            new WorkspaceDriver.Error({ message: `workspace ${workspaceID} is not a zone workspace` }),
          )
        yield* Zone.info(zone, socket).pipe(
          Effect.mapError((error) => new WorkspaceDriver.Error({ message: `zone ${zone}: ${error.message}` })),
        )
        return { binding: { zone } }
      }),
    connect: ({ workspaceID, binding }) =>
      Effect.gen(function* () {
        const zone = typeof binding.zone === "string" && binding.zone.length > 0 ? binding.zone : Zone.zoneOfWorkspace(workspaceID)
        if (!zone)
          return yield* Effect.fail(new WorkspaceDriver.Error({ message: `workspace ${workspaceID} has no zone binding` }))
        yield* Zone.info(zone, socket).pipe(
          Effect.mapError((error) => new WorkspaceDriver.Error({ message: `zone ${zone}: ${error.message}` })),
          Effect.tapError((error) => Effect.sync(() => console.error("zone connect failed:", error.message))),
        )
        return zoneDriver(zone, socket)
      }),
    suspendForIdle: () => Effect.void,
    destroy: () => Effect.void,
  })
}

export const provider = make()

export const registryNode = (providerOptions: ZoneProviderOptions = {}) =>
  WorkspaceProvider.registryNode({ [providerName]: make(providerOptions) })

