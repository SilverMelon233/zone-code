export * as ZoneWorkspace from "./zone.js"

import type { Workspace } from "@zonecode/schema/workspace"
import { Effect } from "effect"
import { Agent } from "../agent/client.js"
import type { Driver } from "../environment/driver.js"
import { WorkspaceDriver } from "./driver.js"
import { WorkspaceProvider } from "./provider.js"

export const providerName = "zone"

export interface ZoneProviderOptions {
  /** Override the socket resolver (defaults to `ZONECODE_AGENTS` / `ZONECODE_AGENT_DIR`). */
  readonly socket?: (agent: string) => string
}

const socketOf = (options: ZoneProviderOptions, agent: string) =>
  options.socket ? options.socket(agent) : Agent.socketFor(agent)

/** Map a Workspace ID (`wrk_zone_<agent>`) to the agent name. */
export const agentOf = (workspaceID: Workspace.ID): string => {
  const name = Agent.agentOfWorkspace(workspaceID)
  if (!name) throw new Error(`not a zone workspace: ${workspaceID}`)
  return name
}

const agentName = (workspaceID: Workspace.ID, binding: WorkspaceProvider.Binding) =>
  typeof binding.agent === "string" && binding.agent.length > 0
    ? binding.agent
    : typeof binding.zone === "string" && binding.zone.length > 0
      ? binding.zone
      : Agent.agentOfWorkspace(workspaceID)

/**
 * Workspace provider backed by a zone agent (see `packages/core/src/agent`).
 * One agent == one Workspace (`wrk_zone_<name>`). The binding records the
 * agent name and its socket so a workspace reconnects without consulting
 * zone-daemon: `{ agent, socket, home }`.
 */
export const make = (providerOptions: ZoneProviderOptions = {}): WorkspaceProvider.Interface =>
  WorkspaceDriver.toProvider({
    home: ({ workspaceID, binding }) =>
      Effect.sync(() => {
        if (typeof binding.home === "string" && binding.home.length > 0) return binding.home
        const name = agentName(workspaceID, binding)
        return name ? `/home/${name}` : undefined
      }),
    create: ({ workspaceID }) =>
      Effect.gen(function* () {
        const name = Agent.agentOfWorkspace(workspaceID)
        if (!name)
          return yield* Effect.fail(
            new WorkspaceDriver.Error({ message: `workspace ${workspaceID} is not a zone workspace` }),
          )
        const socket = socketOf(providerOptions, name)
        const hello = yield* Agent.hello(socket).pipe(
          Effect.mapError((error) => new WorkspaceDriver.Error({ message: `agent ${name}: ${error.message}` })),
        )
        return { binding: { agent: name, socket, home: hello.home } }
      }),
    connect: ({ workspaceID, binding }) =>
      Effect.gen(function* () {
        const name = agentName(workspaceID, binding)
        if (!name)
          return yield* Effect.fail(new WorkspaceDriver.Error({ message: `workspace ${workspaceID} has no agent binding` }))
        const socket = typeof binding.socket === "string" && binding.socket.length > 0 ? binding.socket : socketOf(providerOptions, name)
        return yield* Agent.connect(workspaceID, socket).pipe(
          Effect.mapError((error) => new WorkspaceDriver.Error({ message: `agent ${name}: ${error.message}`, cause: error })),
        )
      }),
    suspendForIdle: () => Effect.void,
    destroy: () => Effect.void,
  })

export const provider = make()

export const registryNode = (providerOptions: ZoneProviderOptions = {}) =>
  WorkspaceProvider.registryNode({ [providerName]: make(providerOptions) })

export type { Driver }
