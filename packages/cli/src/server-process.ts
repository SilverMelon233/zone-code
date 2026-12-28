export * as ServerProcess from "./server-process"

import { NodeServices } from "@effect/platform-node"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Global } from "@zonecode/util/global"
import { ZONECODE_ARTIFACT, ZONECODE_CHANNEL, ZONECODE_VERSION } from "./version"
import { AppProcess } from "@zonecode/util/process"
import { randomBytes } from "node:crypto"
import { Effect, Redacted } from "effect"
import { HttpServer } from "effect/http"
import { Env } from "./env"
import { WebUi } from "./services/web-ui"
import { databasePath } from "./database-path"

export type Options = {
  readonly hostname?: string
  readonly port?: number
  readonly cors?: readonly string[]
}

// The process effect lives until server shutdown; tracing it would parent every request to one process-lifetime trace.
export const run = Effect.fnUntraced(function* (options: Options) {
  return yield* processEffect(options).pipe(
    Effect.provide(
      LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {
        replacements: [
          Global.node.replace(
            Global.layerWith(process.env.ZONECODE_CONFIG_DIR ? { config: process.env.ZONECODE_CONFIG_DIR } : {}),
          ),
        ],
      }),
    ),
    Effect.provide(NodeServices.layer),
  )
})

const processEffect = Effect.fnUntraced(function* (options: Options) {
  const global = yield* Global.Service
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const hostname = options.hostname ?? "127.0.0.1"
      const { start } = yield* Effect.promise(() => import("@zonecode/server/process"))
      const environmentPassword = yield* Env.password
      const password = environmentPassword ? Redacted.value(environmentPassword) : randomBytes(32).toString("base64url")
      if (!password) return yield* Effect.fail(new Error("Missing server password"))
      const transform = yield* WebUi.handler()
      const launch = start(
        {
          app: {
            name: process.env.ZONECODE_CLIENT ?? ZONECODE_ARTIFACT,
            version: ZONECODE_VERSION,
            channel: ZONECODE_CHANNEL,
          },
          hostname,
          port: options.port,
          cors: options.cors,
          password,
          database: {
            path: databasePath(global.data),
          },
          models: {
            url: process.env.ZONECODE_MODELS_URL,
            file: process.env.ZONECODE_MODELS_PATH,
            fetch: !truthy(process.env.ZONECODE_DISABLE_MODELS_FETCH),
          },
          config: {
            directory: process.env.ZONECODE_CONFIG_DIR,
            location: !truthy(
              process.env.ZONECODE_CONFIG_LOCATION_DISABLE ?? process.env.ZONECODE_DISABLE_LOCATION_CONFIG,
            ),
            // Config reads .claude only for skills; CLAUDE.md is gated under instructions.
            claude: !(
              truthy(process.env.ZONECODE_DISABLE_CLAUDE_CODE) ||
              truthy(process.env.ZONECODE_DISABLE_CLAUDE_CODE_SKILLS)
            ),
            file: process.env.ZONECODE_CONFIG,
            content: process.env.ZONECODE_CONFIG_CONTENT,
          },
          instructions: {
            claude: !(
              truthy(process.env.ZONECODE_DISABLE_CLAUDE_CODE) ||
              truthy(process.env.ZONECODE_DISABLE_CLAUDE_CODE_PROMPT)
            ),
          },
          fs: {
            filewatcher: !truthy(
              process.env.ZONECODE_FILEWATCHER_DISABLE ??
                process.env.ZONECODE_DISABLE_FILEWATCHER ??
                process.env.ZONECODE_EXPERIMENTAL_DISABLE_FILEWATCHER,
            ),
            fff:
              process.env.ZONECODE_DISABLE_FFF === undefined
                ? process.platform !== "win32"
                : !truthy(process.env.ZONECODE_DISABLE_FFF),
          },
        },
        undefined,
        transform,
      )
      const server = yield* launch
      const url = HttpServer.formatAddress(server.address)
      console.log(`server listening on ${url}`)
      if (!environmentPassword) console.log(`server password ${password}`)
      yield* Effect.never
    }).pipe(Effect.annotateLogs({ role: "server" })),
  )
})

function truthy(value?: string) {
  return value === "1" || value?.toLowerCase() === "true"
}
