import { expect } from "bun:test"
import { EnvironmentHost } from "@zonecode/core/environment/host"
import { EnvironmentDriver } from "@zonecode/core/environment/driver"
import { WorkspaceConnector } from "@zonecode/core/environment/workspace-connector"
import { Session } from "@zonecode/schema/session"
import { CrossSpawnSpawner } from "@zonecode/util/cross-spawn-spawner"
import { Effect, Layer, Schema } from "effect"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })

const noHostOverrides = [
  CrossSpawnSpawner.node.replace(EnvironmentHost.unavailableSpawnerLayer),
  EnvironmentHost.node.replace(EnvironmentHost.unavailableLayer),
  // No workspace execution plane: connects fail closed, so shell start cannot spawn.
  WorkspaceConnector.node.replace(
    Layer.succeed(
      WorkspaceConnector.Service,
      WorkspaceConnector.Service.of({
        connect: () =>
          Effect.succeed(
            EnvironmentDriver.lazy(Effect.fail(new Error("no execution plane")), {
              module: "test",
              spawnDescription: "no execution plane",
            }),
          ),
        connected: () => Effect.succeed(false),
      }),
    ),
  ),
]

it.live("a shell command that cannot start answers 503, a declared status, instead of 500", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped()
    const { handler } = yield* ServerFetch.makeWithContext(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      { overrides: noHostOverrides },
    )
    const request = (path: string, body: unknown) =>
      Effect.promise(() =>
        handler(
          new Request(`http://zonecode.local${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
      )
    const created = yield* request("/api/session", { zone: tmp.zone })
    const id = Schema.decodeUnknownSync(SessionResponse)(yield* Effect.promise(() => created.json())).data.id

    const failed = yield* request(`/api/session/${id}/shell`, { command: "echo hi" })
    expect(failed.status).toBe(503)
    expect(yield* Effect.promise(() => failed.json())).toMatchObject({
      _tag: "ServiceUnavailableError",
      service: "shell",
    })
  }).pipe(Effect.scoped),
)

it.live("POST /api/shell answers 503 when the host has no execution plane", () =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped()
    const { handler } = yield* ServerFetch.makeWithContext(
      {
        app: { version: "test" },
        database: { path: ":memory:" },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      { overrides: noHostOverrides },
    )
    const post = (pathname: string, body: unknown) =>
      Effect.promise(() => {
        const url = new URL(pathname, "http://zonecode.local")
        url.searchParams.set("zone", tmp.zone)
        return handler(
          new Request(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
      })

    const shellRes = yield* post("/api/shell", { command: "echo hi" })
    expect(shellRes.status).toBe(503)
    expect(yield* Effect.promise(() => shellRes.json())).toMatchObject({
      _tag: "ServiceUnavailableError",
      service: "shell",
    })

  }).pipe(Effect.scoped),
)
