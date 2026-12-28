import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Location } from "@zonecode/core/location"
import { AbsolutePath } from "@zonecode/core/schema"
import { testEffect } from "./lib/effect"

const ref = { zone: "test", directory: AbsolutePath.make("/repo/packages/app") }
const it = testEffect(AppNodeBuilder.build(Location.boundNode(ref)))

describe("Location", () => {
  it.effect("binds a zone root without git metadata", () =>
    Effect.gen(function* () {
      const remoteRef = { zone: "test", directory: AbsolutePath.make("/nonexistent/zone-root") }
      const location = yield* Location.Service.pipe(Effect.provide(AppNodeBuilder.build(Location.boundNode(remoteRef))))

      expect(location.directory).toBe(remoteRef.directory)
      expect(location.zone).toBe("test")
      expect(location.vcs).toBeUndefined()
    }),
  )
})
