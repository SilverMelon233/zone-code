import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Flag } from "@zonecode/core/flag"
import { Effect } from "effect"
import { tmpdir } from "./fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

/** Requests the flags of a fresh location, written with `project` as its zonecode.json, on a server of `channel`. */
const request = (input: { channel: "dev" | "latest"; overrides?: string; project?: object }) =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("zonecode-flag-endpoint-")))
    const global = path.join(tmp.path, "global")
    const project = tmp.path
    yield* Effect.promise(() => fs.mkdir(global))
    if (input.project)
      yield* Effect.promise(() => Bun.write(path.join(project, "zonecode.json"), JSON.stringify(input.project)))
    const handler = yield* ServerFetch.make({
      app: { channel: input.channel, version: "test" },
      database: { path: ":memory:" },
      config: { directory: global, claude: false },
      fs: { filewatcher: false },
      models: { fetch: false },
    }).pipe(Effect.provideService(Flag.Overrides, input.overrides))
    const url = new URL("/api/experimental/flag", "http://zonecode.local")
    url.searchParams.set("zone", tmp.zone)
    const response = yield* Effect.promise(() => handler(new Request(url)))
    return { status: response.status, body: yield* Effect.promise(() => response.json()), project }
  })

it.live("reports sidebar_multi_select on by default in dev builds", () =>
  Effect.gen(function* () {
    const result = yield* request({ channel: "dev" })
    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      zone: expect.objectContaining({ directory: result.project }),
      data: {
        sidebar_multi_select: true,
      },
    })
  }),
)

it.live("reports sidebar_multi_select off by default in releases", () =>
  Effect.gen(function* () {
    const result = yield* request({ channel: "latest" })
    expect(result.body.data).toEqual({
      sidebar_multi_select: false,
    })
  }),
)

it.live("follows the project's zonecode.json", () =>
  Effect.gen(function* () {
    const on = yield* request({ channel: "latest", project: { experimental: { sidebar_multi_select: true } } })
    const off = yield* request({ channel: "dev", project: { experimental: { sidebar_multi_select: false } } })
    expect(on.body.data).toEqual({ sidebar_multi_select: true })
    expect(off.body.data).toEqual({ sidebar_multi_select: false })
  }),
)

it.live("lets ZONECODE_FLAGS override config", () =>
  Effect.gen(function* () {
    const on = yield* request({
      channel: "latest",
      overrides: "sidebar_multi_select",
      project: { experimental: { sidebar_multi_select: false } },
    })
    const off = yield* request({ channel: "dev", overrides: "-sidebar_multi_select" })
    expect(on.body.data).toEqual({ sidebar_multi_select: true })
    expect(off.body.data).toEqual({ sidebar_multi_select: false })
  }),
)

it.live("only reports allowlisted flags", () =>
  Effect.gen(function* () {
    const result = yield* request({ channel: "dev", overrides: "all" })
    expect(Object.keys(result.body.data)).toEqual(["sidebar_multi_select"])
  }),
)
