import { Effect } from "effect"
import { define } from "@zonecode/plugin/effect/plugin"
import { Npm } from "@zonecode/util/npm"
import { loadSDKFactory } from "./sdk-factory.js"

export const DynamicProviderPlugin = define({
  id: "zonecode.provider.dynamic",
  effect: Effect.fn(function* (ctx) {
    const npm = yield* Npm.Service
    yield* ctx.aisdk.hook(
      "sdk",
      Effect.fn(function* (evt) {
        if (evt.sdk) return

        evt.sdk = (yield* loadSDKFactory(npm, evt.package))(evt.options)
      }),
    )
  }),
})
