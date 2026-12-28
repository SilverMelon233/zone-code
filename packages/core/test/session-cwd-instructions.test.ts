import { describe, expect } from "bun:test"
import os from "os"
import { posix } from "node:path"
import { Effect, Layer } from "effect"
import { Database } from "@zonecode/core/database/database"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Environment } from "@zonecode/core/environment/index"
import { Environments } from "@zonecode/core/environments"
import { Global } from "@zonecode/util/global"
import { InstructionDiscovery } from "@zonecode/core/instruction-discovery"
import { InstructionBuiltIns } from "@zonecode/core/instructions/builtins"
import { Instructions } from "@zonecode/core/instructions/index"
import { Location } from "@zonecode/core/location"
import { AbsolutePath } from "@zonecode/core/schema"
import { SessionCwd } from "@zonecode/core/session/cwd"
import { SessionCwdInstructions } from "@zonecode/core/session/cwd-instructions"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { location, localWorkspaceConnector } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { readInitial } from "./lib/instructions"

const directory = AbsolutePath.make("/zone")
const temporary = os.tmpdir()
const bytes = (value: string) => new TextEncoder().encode(value)

const memoryEnvironment = () =>
  Environment.make(Environment.localID, Environment.makeMemoryDriver(), { local: true, path: posix })

const layer = (options?: {
  readonly project?: boolean
  readonly env?: Environment.Interface
}) =>
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Environment.node, InstructionBuiltIns.node, SessionCwdInstructions.node]),
    [
      Location.node.replace(
        Layer.succeed(Location.Service, Location.Service.of(location({ zone: "test", directory }))),
      ),
      Environment.node.replace(Layer.succeed(Environment.Service, options?.env ?? memoryEnvironment())),
      Global.node.replace(Global.layerWith({ config: temporary, tmp: temporary })),
      Environments.node.replace(
        Layer.mock(Environments.Service, { availability: () => Effect.succeed({ _tag: "Ready" }) }),
      ),
      InstructionDiscovery.node.replace(
        Layer.mock(InstructionDiscovery.Service, {
          location: options?.project ?? true,
          global: true,
          claude: true,
        }),
      ), localWorkspaceConnector ])

const load = (cwd: SessionCwd.Resolved | undefined) =>
  Effect.gen(function* () {
    const builtins = yield* InstructionBuiltIns.Service
    const env = yield* Environment.Service
    const instructions = yield* SessionCwdInstructions.Service
    const environment = yield* builtins.load({ cwd: cwd && SessionCwd.describe(cwd, env.id) })
    return Instructions.combine([environment, yield* instructions.load(cwd)])
  })

describe("SessionCwdInstructions", () => {
  const it = testEffect(
    layer({
      env: (() => {
        const env = memoryEnvironment()
        return {
          ...env,
          files: {
            ...env.files,
            read: (path, range) => {
              const seeded: Record<string, string> = {
                "/zone/ZONEINFO.md": "Zone info",
                "/zone/README.md": "User README",
                "/zone/DEVELOP.md": "Developer guide",
                "/zone/AGENTS.md": "ignored agents",
                "/zone/CLAUDE.md": "ignored claude",
                "/zone/sub/AGENTS.md": "ignored nested",
              }
              if (!(path in seeded)) return Effect.fail(new Environment.NotFound({ path }))
              const data = bytes(seeded[path]!)
              return Effect.succeed({
                info: { type: "file" as const, size: data.length, mtimeMs: 0 },
                bytes: range === undefined ? data : data.slice(range.offset, range.offset + range.length),
              })
            },
            stat: (path) =>
              Effect.succeed({
                type: "file" as const,
                size: (path in {
                  "/zone/ZONEINFO.md": 1,
                  "/zone/README.md": 1,
                  "/zone/DEVELOP.md": 1,
                })
                  ? 1
                  : 0,
                mtimeMs: 0,
              }),
          } as Environment.Files,
        }
      })(),
    }),
  )

  it.effect("loads zone-root ZONEINFO.md, README.md and DEVELOP.md, ignoring AGENTS/CLAUDE and nested files", () =>
    Effect.gen(function* () {
      const loaded = yield* readInitial(yield* load(undefined))
      expect(loaded.text).toContain("Instructions from: /zone/ZONEINFO.md\nZone info")
      expect(loaded.text).toContain("Instructions from: /zone/README.md\nUser README")
      expect(loaded.text).toContain("Instructions from: /zone/DEVELOP.md\nDeveloper guide")
      expect(loaded.text).not.toContain("ignored agents")
      expect(loaded.text).not.toContain("ignored claude")
      expect(loaded.text).not.toContain("ignored nested")
      // same set even when cwd points at a nested directory; zone instructions stay zone-root only
      const nested = yield* readInitial(yield* load({ absolute: AbsolutePath.make("/zone/sub"), environment: yield* Environment.Service }))
      expect(nested.text).toContain("Instructions from: /zone/ZONEINFO.md\nZone info")
      expect(nested.text).toContain("Instructions from: /zone/README.md\nUser README")
      expect(nested.text).toContain("Instructions from: /zone/DEVELOP.md\nDeveloper guide")
      expect(nested.text).not.toContain("ignored nested")
    }),
  )

})

const disabledIt = testEffect(layer({ project: false }))
disabledIt.effect("loads nothing when discovery is disabled", () =>
  Effect.gen(function* () {
    const loaded = yield* readInitial(yield* load(undefined))
    expect(loaded.values["core/cwd-instructions"]).toBeUndefined()
  }),
)
