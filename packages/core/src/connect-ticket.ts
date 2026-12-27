export * as ConnectTicket from "./connect-ticket.js"

import type { Workspace } from "@zonecode/schema/workspace"
import { ConnectTicket as ConnectTicketSchema } from "@zonecode/schema/connect-ticket"
import { Cache, Context, Duration, Effect, Layer } from "effect"
import { makeGlobalNode } from "@zonecode/util/effect/app-node"

const DEFAULT_TTL = Duration.seconds(60)
const CAPACITY = 10_000

export const ConnectToken = ConnectTicketSchema.ConnectToken

export type Scope = {
  readonly mcpClient: string
  readonly directory?: string
  readonly workspaceID?: Workspace.ID
}

type Stored = {
  readonly target: string
  readonly directory?: string
  readonly workspaceID?: Workspace.ID
}

export interface Interface {
  issue(input: Scope): Effect.Effect<typeof ConnectToken.Type>
  consume(input: Scope & { readonly ticket: string }): Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@zonecode/ConnectTicket") {}

function stored(scope: Scope): Stored {
  return {
    target: `mcp:${scope.mcpClient}`,
    directory: scope.directory,
    workspaceID: scope.workspaceID,
  }
}

function matches(record: Stored, input: Stored) {
  return (
    record.target === input.target && record.directory === input.directory && record.workspaceID === input.workspaceID
  )
}

const noLookup = () => Effect.die(new Error("ConnectTicket cache must be used via set/invalidateWhen, never get"))

export const make = (ttl: Duration.Input = DEFAULT_TTL) =>
  Effect.gen(function* () {
    const cache = yield* Cache.make<string, Stored>({ capacity: CAPACITY, lookup: noLookup, timeToLive: ttl })
    const expiresIn = Math.max(1, Math.round(Duration.toSeconds(Duration.fromInputUnsafe(ttl))))
    return Service.of({
      issue: Effect.fn("ConnectTicket.issue")(function* (input) {
        const ticket = crypto.randomUUID()
        yield* Cache.set(cache, ticket, stored(input))
        return { ticket, expires_in: expiresIn }
      }),
      consume: Effect.fn("ConnectTicket.consume")(function* (input) {
        return yield* Cache.invalidateWhen(cache, input.ticket, (record) => matches(record, stored(input)))
      }),
    })
  })

const layer = Layer.effect(Service, make())

export const node = makeGlobalNode({ service: Service, layer: layer, deps: [] })
