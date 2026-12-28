export * as SessionInstructions from "./instructions.js"

import { makeLocationNode } from "@zonecode/util/effect/app-node"
import { Context, Effect, Layer, Result } from "effect"
import { Environment } from "../environment/index.js"
import { InstructionDiscovery } from "../instruction-discovery.js"
import { Instructions } from "../instructions/index.js"
import { Location } from "../location.js"

// Guidance belongs in context; a file this large is not guidance, so it is skipped instead of crowding out history.
export const MAX_BYTES = 512 * 1024
const decoder = new TextDecoder()

export interface Interface {
  /** Retained as a no-op: zone instructions are static ZONEINFO.md + README.md + DEVELOP.md at the zone root. */
  readonly discover: (input: unknown) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@zonecode/SessionInstructions") {}

export const readFile = (
  environment: Pick<Environment.Interface, "files" | "available">,
  target: string,
  displayPath = target,
): Effect.Effect<InstructionDiscovery.File | Instructions.Unavailable | undefined> =>
  !environment.available
    ? Effect.undefined
    : // One bounded read follows symlinks and rejects oversized targets before decoding.
      Effect.result(environment.files.read(target, { offset: 0, length: MAX_BYTES + 1 })).pipe(
        Effect.map((file) => {
          if (Result.isFailure(file))
            return file.failure._tag === "Environment.Failed" && !isAccessDenied(file.failure.cause)
              ? Instructions.unavailable
              : undefined
          if (file.success.info.size > MAX_BYTES || file.success.bytes.byteLength > MAX_BYTES) return undefined
          return new InstructionDiscovery.File({
            path: displayPath,
            content: decoder.decode(file.success.bytes),
          })
        }),
      )

/** Reads every existing instruction file directly from one directory, never walking ancestors. */
export const readEach = Effect.fn("SessionInstructions.readEach")(function* (options: {
  readonly environment: Pick<Environment.Interface, "files" | "path" | "available">
  readonly directory: string
  readonly names: ReadonlyArray<string>
  readonly formatPath?: (filepath: string) => string
}) {
  const outcomes = yield* Effect.forEach(
    options.names.map((name) => options.environment.path.join(options.directory, name)),
    (target) => readFile(options.environment, target, options.formatPath ? options.formatPath(target) : target),
    { concurrency: "unbounded" },
  )
  return {
    files: outcomes.filter((item): item is InstructionDiscovery.File => item instanceof InstructionDiscovery.File),
    unavailable: outcomes.some((item) => item === Instructions.unavailable),
  }
})

const layer = Layer.succeed(Service, Service.of({ discover: () => Effect.void }))

function isAccessDenied(cause: unknown) {
  return (
    cause !== null &&
    typeof cause === "object" &&
    "code" in cause &&
    (cause.code === "EPERM" || cause.code === "EACCES")
  )
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Environment.node, Location.node],
})
