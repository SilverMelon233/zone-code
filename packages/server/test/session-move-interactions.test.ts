import { expect } from "bun:test"
import { Effect } from "effect"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"
import { makeRequest, options, untilEmpty, waitForAskPermission } from "./fixture/interactions"

// Sessions live at their zone root and never move to another zone. A rejected move must leave the
// session's pending forms and permissions in its own Location, where they remain answerable.
it.live(
  "keeps pending form and permission when a move is rejected",
  () =>
    Effect.gen(function* () {
      const source = yield* tmpdirScoped()
      const destination = yield* tmpdirScoped()
      const handler = yield* ServerFetch.make(options)
      const request = makeRequest(handler)
      const sourceHeaders = { "x-zonecode-zone": source.zone }
      yield* waitForAskPermission(request, sourceHeaders)

      const created = yield* request("/api/session", { body: { zone: source.zone } })
      const sessionID = (created.body as { data: { id: string } }).data.id
      const form = yield* request(`/api/session/${sessionID}/form`, {
        body: { title: "Pick one", fields: [{ key: "answer", type: "string" }] },
      })
      expect(form.status).toBe(200)
      const formID = (form.body as { data: { id: string } }).data.id
      const permission = yield* request(`/api/session/${sessionID}/permission`, {
        body: { action: "shell", resources: ["pwd"] },
        headers: sourceHeaders,
      })
      expect(permission.body).toMatchObject({ data: { effect: "ask" } })
      const permissionID = (permission.body as { data: { id: string } }).data.id

      // Both are pending in the session's Location before the rejected move.
      expect((yield* request("/api/form", { headers: sourceHeaders })).body).toMatchObject({
        data: [{ id: formID }],
      })
      expect((yield* request("/api/permission/request", { headers: sourceHeaders })).body).toMatchObject({
        data: [{ id: permissionID }],
      })

      // Moving to another zone is rejected.
      expect(
        yield* request(`/api/session/${sessionID}/move`, {
          body: { zone: { zone: destination.zone, directory: destination.path } },
        }),
      ).toMatchObject({ status: 400 })

      // Moving to the same zone root is the only accepted move.
      expect(
        yield* request(`/api/session/${sessionID}/move`, {
          body: { zone: { zone: source.zone, directory: source.path } },
        }),
      ).toMatchObject({ status: 204 })

      // The pending interactions stay in the source Location and remain answerable.
      expect((yield* request("/api/form", { headers: sourceHeaders })).body).toMatchObject({
        data: [{ id: formID }],
      })
      expect((yield* request("/api/permission/request", { headers: sourceHeaders })).body).toMatchObject({
        data: [{ id: permissionID }],
      })
      expect(
        yield* request(`/api/session/${sessionID}/form/${formID}/reply`, {
          body: { answer: { answer: "done" } },
          headers: sourceHeaders,
        }),
      ).toMatchObject({ status: 204 })
      expect(
        yield* request(`/api/session/${sessionID}/permission/${permissionID}/reply`, {
          body: { decision: "reject" },
          headers: sourceHeaders,
        }),
      ).toMatchObject({ status: 204 })

      expect((yield* untilEmpty(request, "/api/form", sourceHeaders)).body).toMatchObject({ data: [] })
      expect((yield* untilEmpty(request, "/api/permission/request", sourceHeaders)).body).toMatchObject({
        data: [],
      })
    }).pipe(Effect.scoped),
  { timeout: 15_000 },
)
