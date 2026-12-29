import { afterEach, describe, expect, test } from "bun:test"
import { createEffect, createMemo, createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { ZoneCode, type PermissionRequest, type SessionInfo } from "@zonecode/client/promise"
import { createData, type CreateDataInput } from "@zonecode/client/solid"
import { sessionRequests, sessionStatus } from "./project-avatar-state"

const LOCATION = { zone: "project", directory: "/project" }

const sessionInfo = (id: string, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  title: id,
  zone: LOCATION,
  ...extra,
})

function createTestCtx() {
  let listCalls = 0
  const [permissionBySession, setPermissionBySession] = createStore<Record<string, PermissionRequest[]>>({})

  const api = ZoneCode.make({
    baseUrl: "http://zonecode.local",
    fetch: Object.assign(
      async () => Response.json({ data: [] }),
      { preconnect: () => {} },
    ),
  })

  const events: CreateDataInput["event"] = {
    on: () => () => {},
    listen: () => () => {},
  }

  const data = createData({
    api: () => api,
    directory: LOCATION.directory,
    connection: { status: () => "connected" },
    event: events,
  })

  const trackedSession = {
    ...data.session,
    list() {
      listCalls += 1

      return data.session.list()
    },
    permission: {
      ...data.session.permission,
      list(sessionID: string) {
        return permissionBySession[sessionID] ?? data.session.permission.list(sessionID)
      },
    },
  }

  const ctx = {
    data: {
      ...data,
      session: trackedSession,
    },
    autoApprove: {
      state: () => ({ status: "pending" as const }),
    },
    notification: {
      session: {
        unread: () => false,
      },
    },
  }

  return {
    ctx,
    data,
    listCalls: () => listCalls,
    setPermissions: (sessionID: string, list: PermissionRequest[]) => {
      setPermissionBySession(sessionID, list)
    },
  }
}

const restores: Array<() => void> = []

afterEach(() => {
  while (restores.length > 0) restores.pop()?.()
})

describe("project-avatar-state", () => {
  test("tracks active session and idle transitions with O(1) reactive fan-out and 0 session.list() scans", () => {
    const count = 50

    const state = createRoot((dispose) => {
      restores.push(dispose)

      const env = createTestCtx()
      const rootIds = Array.from({ length: count }, (_, index) => `ses_${index}`)

      rootIds.forEach((id) => env.data.session.remember(sessionInfo(id)))

      const evalCounts = Array.from({ length: count }, () => 0)

      const statuses = rootIds.map((id, index) =>
        createMemo(() => {
          evalCounts[index] += 1

          return sessionStatus(env.ctx, id, { autoApprove: false })
        }),
      )

      statuses.forEach((status) => {
        createEffect(() => {
          status()
        })
      })

      return { env, evalCounts, statuses }
    })

    expect(state.statuses.every((status) => status() === "idle")).toBe(true)
    expect(state.env.listCalls()).toBe(0)

    state.evalCounts.fill(0)

    // Root session starts running: only ses_0 re-evaluates.
    state.env.data.session.setStatus("ses_0", "running")
    expect(state.statuses[0]()).toBe("running")
    expect(state.evalCounts[0]).toBe(1)
    expect(state.evalCounts.slice(1)).toEqual(Array.from({ length: count - 1 }, () => 0))
    expect(state.env.listCalls()).toBe(0)

    // Root session returns to idle.
    state.env.data.session.setStatus("ses_0", "idle")
    expect(state.statuses[0]()).toBe("idle")
    expect(state.evalCounts[0]).toBe(2)
    expect(state.evalCounts.slice(1)).toEqual(Array.from({ length: count - 1 }, () => 0))
    expect(state.env.listCalls()).toBe(0)

    // Permission arriving on the session marks only it as needing input, with O(1) reactive fan-out.
    // SAFETY: sessionPermissionRequest inspects only id, sessionID, and metadata.required.
    const perm = (id: string, sessionID: string) => ({ id, sessionID }) as PermissionRequest
    const beforePerm = state.evalCounts[0]
    state.env.setPermissions("ses_0", [perm("perm_0", "ses_0")])
    expect(state.statuses[0]()).toBe("input")
    expect(state.evalCounts[0]).toBe(beforePerm + 1)
    expect(state.evalCounts.slice(1)).toEqual(Array.from({ length: count - 1 }, () => 0))
    expect(state.env.listCalls()).toBe(0)

    state.env.setPermissions("ses_0", [])
    expect(state.statuses[0]()).toBe("idle")
    expect(state.evalCounts[0]).toBe(beforePerm + 2)
    expect(state.evalCounts.slice(1)).toEqual(Array.from({ length: count - 1 }, () => 0))
    expect(state.env.listCalls()).toBe(0)

    // Updating unrelated session metadata does not re-evaluate other tabs or call list().
    const beforeUnrelated = state.evalCounts[0]
    state.env.data.session.remember(
      sessionInfo("ses_1", { title: "Changed", cost: 4, time: { created: 1, updated: 50 } }),
    )
    expect(state.evalCounts[0]).toBe(beforeUnrelated)
    expect(state.evalCounts.slice(2)).toEqual(Array.from({ length: count - 2 }, () => 0))
    expect(state.env.listCalls()).toBe(0)
  })

  test("sessionRequests resolves the session's own requests without scanning session.list()", () => {
    const state = createRoot((dispose) => {
      restores.push(dispose)

      const env = createTestCtx()

      env.data.session.remember(sessionInfo("root"))
      Array.from({ length: 40 }, (_, index) => env.data.session.remember(sessionInfo(`other_${index}`)))

      // SAFETY: sessionPermissionRequest inspects only id, sessionID, and metadata.required.
      const perm = (id: string, sessionID: string) => ({ id, sessionID }) as PermissionRequest

      env.setPermissions("root", [perm("perm_root", "root")])

      return { env }
    })

    const rootRequests = sessionRequests(state.env.ctx, "root", false)
    expect(rootRequests.permission?.id).toBe("perm_root")
    expect(state.env.listCalls()).toBe(0)
  })
})
