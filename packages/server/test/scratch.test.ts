import { expect } from "bun:test"
import { Effect, Schedule } from "effect"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { makeRequest } from "./fixture/interactions"
import { serveRoutes } from "./fixture/routes"

// Sessions live only at zone roots now; moving to a directory outside the zone is rejected.
it.live("sessions move only within their zone root", () =>
  Effect.gen(function* () {
    const api = yield* serveRoutes({
      database: { path: ":memory:" },
      config: { location: false, claude: false },
      fs: { filewatcher: false },
      models: { fetch: false },
    })
    const zone = yield* tmpdirScoped()
    const other = yield* tmpdirScoped()
    const request = makeRequest(api.handler)
    const created = yield* request("/api/session", { body: { zone: zone.zone } })
    expect(created.status).toBe(200)
    const session = (created.body as { data: { id: string } }).data
    const sessionPath = `/api/session/${session.id}`

    // Moving to another zone is rejected.
    expect(
      (yield* request(`${sessionPath}/move`, {
        body: { zone: { zone: other.zone, directory: other.path } },
      })).status,
    ).toBeGreaterThanOrEqual(400)

    // Moving to the same zone root is accepted.
    expect(
      (yield* request(`${sessionPath}/move`, {
        body: { zone: { zone: zone.zone, directory: zone.path } },
      })).status,
    ).toBe(204)
    const moved = yield* request(sessionPath).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("20 millis"),
        until: (result) =>
          (result.body as { data: { zone: { directory: string } } }).data.zone.directory === zone.path,
      }),
      Effect.timeout("5 seconds"),
    )
    expect(moved.body).toMatchObject({ data: { id: session.id, zone: { zone: zone.zone, directory: zone.path } } })
  }),
)
