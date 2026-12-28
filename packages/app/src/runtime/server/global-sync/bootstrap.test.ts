import { describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/solid-query"
import { ZoneCode } from "@zonecode/client/promise"
import { createStore } from "solid-js/store"
import { bootstrapGlobal, loadProjectsQuery } from "./bootstrap"
import { ServerScope } from "@/runtime/server/scope"
import type { ServerSync } from "@/runtime/server/sync"

test("bootstraps zones as project-shaped records through the native store setter", async () => {
  const api = ZoneCode.make({
    baseUrl: "http://zonecode.local",
    fetch: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(new Request(input, init).url)

        if (url.pathname === "/api/zone")
          return Response.json({
            data: [
              { name: "zone001", home: "/home/zone001", workspaceID: "zone:zone001", memoryMax: 0, cpuMax: 0, pidsMax: 0 },
              { name: "zone002", home: "/home/zone002", workspaceID: "zone:zone002", memoryMax: 0, cpuMax: 0, pidsMax: 0 },
            ],
          })
        throw new Error(`Unexpected request: ${url.pathname}`)
      },
      { preconnect() {} },
    ),
  })

  const [store, setStore] = createStore<ServerSync["data"]>({
    path: { state: "", config: "", worktree: "", directory: "", home: "" },
    project: [],
    provider_auth: {},
    config: {},
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  try {
    await bootstrapGlobal({ serverAPI: api, scope: ServerScope.local, setGlobalStore: setStore, queryClient })
    expect(store.project.map((project) => [project.id, project.worktree])).toEqual([
      ["zone:zone001", "/home/zone001"],
      ["zone:zone002", "/home/zone002"],
    ])
    expect(store.config).toEqual({})
  } finally {
    queryClient.clear()
  }
})

describe("query keys", () => {
  test("loads zones in server order from /api/zone", async () => {
    const requests: string[] = []

    const api = ZoneCode.make({
      baseUrl: "http://localhost:3000",
      fetch: Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(new Request(input, init).url)
          requests.push(url.pathname)

          if (url.pathname !== "/api/zone") throw new Error(`Unexpected request: ${url}`)

          return Response.json({
            data: [
              { name: "b", home: "/home/b", workspaceID: "zone:b", memoryMax: 0, cpuMax: 0, pidsMax: 0 },
              { name: "a", home: "/home/a", workspaceID: "zone:a", memoryMax: 0, cpuMax: 0, pidsMax: 0 },
            ],
          })
        },
        { preconnect() {} },
      ),
    })

    const result = await new QueryClient().fetchQuery(loadProjectsQuery(ServerScope.local, api.zone))

    expect(requests).toEqual(["/api/zone"])
    expect(result).toMatchObject([
      { id: "zone:b", worktree: "/home/b", zone: "b" },
      { id: "zone:a", worktree: "/home/a", zone: "a" },
    ])
  })
})
