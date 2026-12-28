import { describe, expect } from "bun:test"
import { posix } from "node:path"
import { Effect, Layer } from "effect"
import { Environment } from "@zonecode/core/environment/index"
import { InstructionDiscovery } from "@zonecode/core/instruction-discovery"
import { SessionInstructions } from "@zonecode/core/session/instructions"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Location } from "@zonecode/core/location"
import { AbsolutePath } from "@zonecode/core/schema"
import { location, localWorkspaceConnector } from "./fixture/location"
import { testEffect } from "./lib/effect"

const environment = Layer.succeed(
  Environment.Service,
  Environment.Service.of({
    id: Environment.localID,
    local: true,
    available: true,
    path: posix,
  } as never),
)

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Environment.node, Location.node]), [
    Environment.node.replace(environment),
    Location.node.replace(
      Layer.succeed(Location.Service, Location.Service.of(location({ zone: "test", directory: AbsolutePath.make("/zone") }))),
    ), localWorkspaceConnector ]),
)

describe("SessionInstructions.readEach", () => {
  it.effect("reads zone-root ZONEINFO.md, README.md and DEVELOP.md in order without walking ancestors", () =>
    Effect.gen(function* () {
      const env = yield* Environment.Service
      const seen: string[] = []
      const readEnv = {
        ...env,
        files: {
          ...env.files,
          read: (target: string) =>
            Effect.sync(() => void seen.push(target)).pipe(
              Effect.andThen(
                target === "/zone/ZONEINFO.md"
                  ? Effect.succeed({
                      info: { type: "file" as const, size: 8, mtimeMs: 0 },
                      bytes: new TextEncoder().encode("zoneinfo"),
                    })
                  : target === "/zone/README.md"
                    ? Effect.succeed({
                        info: { type: "file" as const, size: 5, mtimeMs: 0 },
                        bytes: new TextEncoder().encode("readme"),
                      })
                    : target === "/zone/DEVELOP.md"
                      ? Effect.succeed({
                          info: { type: "file" as const, size: 6, mtimeMs: 0 },
                          bytes: new TextEncoder().encode("develop"),
                        })
                      : Effect.fail(new Environment.NotFound({ path: target })),
              ),
            ),
        },
      } as Environment.Interface
      const result = yield* SessionInstructions.readEach({
        environment: readEnv,
        directory: "/zone/sub",
        names: InstructionDiscovery.filenames(),
      })
      expect(seen).toEqual(["/zone/sub/ZONEINFO.md", "/zone/sub/README.md", "/zone/sub/DEVELOP.md"])
      expect(result.files).toEqual([])
      const root = yield* SessionInstructions.readEach({
        environment: readEnv,
        directory: "/zone",
        names: InstructionDiscovery.filenames(),
      })
      expect(root.files.map((file) => [file.path, file.content])).toEqual([
        ["/zone/ZONEINFO.md", "zoneinfo"],
        ["/zone/README.md", "readme"],
        ["/zone/DEVELOP.md", "develop"],
      ])
    }),
  )
})
