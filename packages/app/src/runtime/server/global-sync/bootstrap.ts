import type { Config, Project } from "@/runtime/server/types"
import type { ZoneListOutput } from "@zonecode/client/promise"
import { retry } from "@zonecode/util/retry"
import type { SetStoreFunction } from "solid-js/store"
import type { GlobalStore } from "./types"
import { QueryClient, queryOptions } from "@tanstack/solid-query"
import type { ServerScope } from "@/runtime/server/scope"

export const loadGlobalConfigQuery = (scope: ServerScope) =>
  queryOptions({
    queryKey: [scope, "config"],
    // TODO: Restore config loading when the V2 client exposes a config API.
    queryFn: async (): Promise<Config> => ({}),
  })

type ZoneApi = {
  readonly list: () => Promise<ZoneListOutput>
}

/** Builds client project-shaped views from the server's zones, most recently active first. */
export function projectsFromZones(zones: ZoneListOutput): Project[] {
  return zones.map((zone, index) => ({
    id: `zone:${zone.name}`,
    zone: zone.name,
    canonical: zone.home,
    worktree: zone.home,
    name: zone.name,
    sandboxes: [],
    time: { created: 0, updated: 0, active: zones.length - index },
  }))
}

export const loadProjectsQuery = (scope: ServerScope, zones: ZoneApi) =>
  queryOptions({
    queryKey: [scope, "project"],
    queryFn: () => retry(() => zones.list().then(projectsFromZones)),
  })

export function loadProjects(input: {
  scope: ServerScope
  zones: ZoneApi
  setGlobalStore: SetStoreFunction<GlobalStore>
  queryClient: QueryClient
}) {
  return input.queryClient.fetchQuery(loadProjectsQuery(input.scope, input.zones)).then((data) =>
    input.setGlobalStore("project", data),
  )
}

export async function bootstrapGlobal(input: {
  serverAPI: {
    readonly zone: ZoneApi
  }
  scope: ServerScope
  setGlobalStore: SetStoreFunction<GlobalStore>
  queryClient: QueryClient
}) {
  await Promise.allSettled([
    input.queryClient.fetchQuery(loadGlobalConfigQuery(input.scope)),
    loadProjects({
      scope: input.scope,
      zones: input.serverAPI.zone,
      setGlobalStore: input.setGlobalStore,
      queryClient: input.queryClient,
    }),
  ])
}

export function inferHomeDirectory(path: string) {
  const normalized = path.replaceAll("\\", "/")
  const match = /^(\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:\/Users\/[^/]+)(?=\/|$)/.exec(normalized)

  if (!match) return ""

  return path.includes("\\") ? match[1]!.replaceAll("/", "\\") : match[1]!
}
