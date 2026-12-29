import { expect } from "bun:test"
import { Session } from "@zonecode/schema/session"
import { Effect, Schema } from "effect"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const SessionResponse = Schema.Struct({ data: Schema.toEncoded(Session.Info) })
const SessionsResponse = Schema.Struct({ data: Schema.Array(Schema.toEncoded(Session.Info)) })

it.live("creates a session in the requested zone and lists it by directory", () =>
  Effect.gen(function* () {
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: ":memory:" },
      fs: { filewatcher: false },
    })
    const create = (body: unknown) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request("http://zonecode.local/api/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
        expect(response.status).toBe(200)
        return Schema.decodeUnknownSync(SessionResponse)(await response.json()).data
      })
    const created = yield* create({ title: "Session", zone: "zone001" })
    const response = yield* Effect.promise(() =>
      handler(new Request("http://zonecode.local/api/session?directory=/home/zone001")),
    )
    expect(response.status).toBe(200)
    const sessions = Schema.decodeUnknownSync(SessionsResponse)(yield* Effect.promise(() => response.json()))

    expect(created).toMatchObject({ zone: { zone: "zone001" } })
    expect(sessions.data.map((session) => session.id)).toEqual([created.id])
  }).pipe(Effect.scoped),
)
