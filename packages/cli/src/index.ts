#!/usr/bin/env bun

import { ensurePluginRuntime } from "@zonecode/plugin/runtime"
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Cause, Effect } from "effect"
import { defaultTeardown, getErrorReported } from "effect/Runtime"
import { Commands } from "./commands/commands"
import { Runtime } from "./framework/runtime"
import { Observability } from "@zonecode/util/observability"
import { ZONECODE_ARTIFACT, ZONECODE_CHANNEL, ZONECODE_VERSION } from "./version"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Global } from "@zonecode/util/global"
import { AppProcess } from "@zonecode/util/process"
import { Heap } from "./heap"
import { CpuProfile } from "./cpu-profile"
import { ShutdownDeadline } from "./shutdown-deadline"

// Keep requests to the local server off any proxy. Bun reads lowercase `no_proxy` alone whenever it is set, so both
// spellings get the same merged list.
const noProxy = [
  ...new Set(
    [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1,localhost,::1"].flatMap((value) =>
      (value ?? "").split(",").flatMap((entry) => entry.trim() || []),
    ),
  ),
].join(",")

process.env.NO_PROXY = noProxy
process.env.no_proxy = noProxy

ensurePluginRuntime()

let terminated = false

const Handlers = Runtime.handlers(Commands, {
  serve: () => import("./commands/handlers/serve").then((module) => ({ default: module.default as never })),
})

Effect.gen(function* () {
  yield* Heap.listen
  yield* CpuProfile.listen
  yield* ShutdownDeadline.install()
  // runMain reports every signal interruption as 130; remember a SIGTERM so the exit code is 143.
  process.once("SIGTERM", () => {
    terminated = true
  })
  const runFork = Effect.runForkWith(yield* Effect.context<never>())
  const uncaughtException = (cause: Error, origin: "uncaughtException" | "unhandledRejection") => {
    runFork(Effect.logError("uncaught exception", { cause, origin }))
  }
  const unhandledRejection = (cause: unknown) => {
    runFork(Effect.logError("unhandled rejection", { cause }))
  }
  process.on("uncaughtException", uncaughtException)
  process.on("unhandledRejection", unhandledRejection)
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      process.off("uncaughtException", uncaughtException)
      process.off("unhandledRejection", unhandledRejection)
    }),
  )
  yield* Effect.logInfo("cli starting", {
    version: ZONECODE_VERSION,
    channel: ZONECODE_CHANNEL,
    args: process.argv.slice(2),
  })
  return yield* Runtime.run(Commands, Handlers, { version: ZONECODE_VERSION })
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logError("cli process failed", { cause }).pipe(Effect.andThen(Effect.failCause(cause))),
  ),
  Effect.annotateLogs({ role: "cli" }),
  Effect.provide(
    LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {
      replacements: [
        Global.node.replace(
          Global.layerWith(process.env.ZONECODE_CONFIG_DIR ? { config: process.env.ZONECODE_CONFIG_DIR } : {}),
        ),
      ],
    }),
  ),
  Effect.provide(
    Observability.layer({
      endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
      headers: process.env.OTEL_EXPORTER_OTLP_HEADERS,
      client: process.env.ZONECODE_CLIENT ?? ZONECODE_ARTIFACT,
      version: ZONECODE_VERSION,
      channel: ZONECODE_CHANNEL,
    }),
  ),
  Effect.provide(NodeServices.layer),
  Effect.scoped,
  // runMain's default reporter logs the fatal cause to stdout. Write it to stderr instead.
  Effect.tapCause((cause) =>
    Effect.sync(() => {
      if (Cause.hasInterruptsOnly(cause)) return
      if (!getErrorReported(Cause.squash(cause))) return
      process.stderr.write(Cause.pretty(cause) + "\n")
    }),
  ),
  NodeRuntime.runMain({
    disableErrorReporting: true,
    teardown: (exit) =>
      defaultTeardown(exit, (code) => {
        const status = code === 0 ? (process.exitCode ?? 0) : code === 130 && terminated ? 143 : code
        void Promise.all(
          [process.stdout, process.stderr].map(
            (stream) => new Promise<void>((resolve) => stream.end(() => resolve())),
          ),
        ).then(() => process.exit(status))
      }),
  }),
)
