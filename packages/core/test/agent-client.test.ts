import { describe, expect } from "bun:test"
import { Effect, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { Agent } from "../src/agent/client"
import { Environment } from "../src/environment/index"
import { Workspace } from "../src/workspace"
import { it } from "./lib/effect"

/**
 * An in-memory agent speaking the worker wire protocol over a pair of
 * carriers, to exercise the framing + Environment.Driver path of
 * Agent.connect without spawning the Go binary.
 */

const text = (value: string) => new TextEncoder().encode(value)
const utf8 = new TextDecoder()

describe("Agent.connect", () => {
  it.effect("connects to an agent wire endpoint and runs files and commands", () =>
    Effect.gen(function* () {
      // A minimal in-memory agent: echoes fs writes, runs `echo` via a fake process.
      const AgentServer = yield* Effect.promise(() => import("./fixture/agent-server"))
      const server = yield* Effect.promise(() => AgentServer.start())
      const driver = yield* Agent.connect(
        Workspace.ID.make("wrk_zone_demo"),
        server.socket,
      )
      const env = Environment.workspace(Workspace.ID.make("wrk_zone_demo"), driver)
      yield* env.files.write("/work/hello.txt", text("hello agent"))
      const read = yield* env.files.read("/work/hello.txt")
      expect(utf8.decode(read.bytes)).toBe("hello agent")
      const listing = yield* env.files.list("/work")
      expect(listing.map((entry) => entry.name)).toContain("hello.txt")

      const handle = yield* env.spawner.spawn(
        ChildProcess.make("echo", ["hi"], { cwd: "/work", stdout: "pipe" }),
      )
      const out = yield* Stream.mkString(Stream.decodeText(handle.stdout))
      expect(out).toBe("hi\n")
      expect(yield* handle.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
    }),
  )
})
