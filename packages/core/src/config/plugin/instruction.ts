export * as ConfigInstructionPlugin from "./instruction.js"

import { define } from "@zonecode/plugin/effect/plugin"
import { FSUtil } from "@zonecode/util/fs-util"
import { Global } from "@zonecode/util/global"
import path from "path"
import { Effect, PubSub, Semaphore, Stream } from "effect"
import { Config } from "../../config.js"
import { Environment } from "../../environment/index.js"
import { Watcher } from "../../filesystem/watcher.js"
import { InstructionDiscovery } from "../../instruction-discovery.js"
import { Instructions } from "../../instructions/index.js"
import { Location } from "../../location.js"
import { SessionInstructions } from "../../session/instructions.js"

type Loaded =
  | { readonly type: "available"; readonly files: InstructionDiscovery.File[] }
  | { readonly type: "unavailable" }

export const Plugin = define({
  id: "zonecode.config.instruction",
  effect: Effect.fn(function* (ctx) {
    const discovery = yield* InstructionDiscovery.Service
    yield* Effect.gen(function* () {
      const config = yield* Config.Service
      const environment = yield* Environment.Service
      const fs = yield* FSUtil.Service
      const global = yield* Global.Service
      const location = yield* Location.Service
      const watcher = yield* Watcher.Service
      const changes = yield* PubSub.sliding<string>(1)
      const lock = Semaphore.makeUnsafe(1)
      const rules = environment.path
      const start = environment.local ? yield* fs.resolve(location.directory) : location.directory
      const names = InstructionDiscovery.filenames(discovery)
      const zoneRoot = environment.local && discovery.location
      const loaded: { current: Loaded } = { current: { type: "available", files: [] } }

      const publish = (update: Watcher.Update) => PubSub.publish(changes, update.path).pipe(Effect.asVoid)
      const candidates = zoneRoot ? names.map((name) => rules.join(start, name)) : []
      for (const file of new Set(candidates)) {
        const updates = yield* watcher.subscribe({ path: file, type: "file" })
        yield* updates.pipe(Stream.runForEach(publish), Effect.forkScoped({ startImmediately: true }))
      }


      const configured: { sources: string[] } = { sources: [] }
      const zoneFiles = Effect.fn("ConfigInstructionPlugin.zoneFiles")(function* () {
        if (!zoneRoot) return [] as InstructionDiscovery.File[] | Instructions.Unavailable
        const discovered = yield* SessionInstructions.readEach({
          environment,
          directory: start,
          names,
        })
        if (discovered.unavailable) return Instructions.unavailable
        const files = [...discovered.files]
        for (const source of configured.sources) {
          if (isUrl(source)) continue
          const expanded = FSUtil.expandHome(source, global.home)
          const matches = path.isAbsolute(expanded)
            ? (yield* fs.existsSafe(expanded))
              ? [expanded]
              : []
            : yield* fs.scan(expanded, { cwd: start, absolute: true, include: "file", dot: true }).pipe(
                Effect.orElseSucceed(() => [] as string[]),
              )
          for (const resolved of matches.toSorted()) {
            const found = yield* SessionInstructions.readFile(environment, resolved)
            if (found === Instructions.unavailable) return Instructions.unavailable
            if (found instanceof InstructionDiscovery.File) files.push(found)
          }
        }
        return files
      })

      const isolate = <A, E, R>(source: string, effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to load instruction source", { source, cause }).pipe(
              Effect.as(Instructions.unavailable),
            ),
          ),
        )

      const refresh = Effect.fn("ConfigInstructionPlugin.refresh")(function* (file?: string) {
        const entries = yield* config.entries()
        configured.sources = Array.from(
          new Set(entries.flatMap((entry) => (entry.type === "document" ? (entry.info.instructions ?? []) : []))),
        )
        const files = yield* isolate("zone", zoneFiles())
        loaded.current = Array.isArray(files)
          ? { type: "available", files }
          : { type: "unavailable" }
        if (!file) return
        yield* Effect.logDebug("instructions rescanned", {
          file,
          instructions: loaded.current.type === "available" ? loaded.current.files.map((item) => item.path) : "unavailable",
        })
      }, (effect, _file?: string) => lock.withPermit(effect))

      const updates = yield* PubSub.subscribe(changes)
      yield* Stream.fromSubscription(updates).pipe(
        Stream.debounce("100 millis"),
        Stream.runForEach((file) => refresh(file).pipe(Effect.andThen(discovery.reload()))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
        Stream.runForEach(() => refresh().pipe(Effect.andThen(discovery.reload()))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* refresh()
      yield* discovery.transform((editor) => {
        if (loaded.current.type === "unavailable") {
          editor.unavailable()
          return
        }
        for (const file of loaded.current.files) editor.add(file)
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to activate instruction source", { cause }).pipe(
          Effect.andThen(discovery.transform((editor) => editor.unavailable())),
          Effect.asVoid,
        ),
      ),
    )
  }),
})


function isUrl(source: string) {
  return URL.canParse(source) && /^https?:$/.test(new URL(source).protocol)
}
