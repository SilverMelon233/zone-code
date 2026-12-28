import type { Config } from "@/runtime/server/types"
import { getOwner, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { type ServerSDK } from "./client"
import { bootstrapGlobal, loadGlobalConfigQuery, loadProjects, loadProjectsQuery } from "./global-sync/bootstrap"
import { createChildStoreManager } from "./global-sync/child-store"
import type { GlobalStore, ProjectMeta } from "./global-sync/types"
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/solid-query"
import { persisted } from "@/runtime/persistence/storage"
import { createConnectionSync } from "./server-sync/connection"
import type { Data } from "@zonecode/client/solid"

function createServerSyncContextInner(serverSDK: ServerSDK, data: Data) {
  const language = useLanguage()
  const owner = getOwner()

  if (!owner) throw new Error("ServerSync must be created within owner")

  const connected = () => serverSDK.connection.status() === "connected"

  const [configQuery] = useQueries(() => ({
    queries: [{ ...loadGlobalConfigQuery(serverSDK.scope), enabled: connected() }],
  }))

  const [globalStore, setGlobalStore] = createStore<GlobalStore>({
    project: [],
    provider_auth: {},
    get path() {
      return { state: "", config: "", worktree: "", directory: "", home: "" }
    },
    get config() {
      if (configQuery.isPending) return {}

      return configQuery.data ?? {}
    },
  })

  const queryClient = useQueryClient()

  const bootstrap = useQuery(() => ({
    queryKey: [serverSDK.scope, "bootstrap"],
    queryFn: async () => {
      await bootstrapGlobal({
        serverAPI: serverSDK.api,
        scope: serverSDK.scope,
        setGlobalStore,
        queryClient,
      })

      return Date.now()
    },
    enabled: connected(),
  }))

  const children = createChildStoreManager({
    owner,
    scope: serverSDK.scope,
    persist: persisted,
    translate: language.t,
    data,
    global: {
      get path() {
        return globalStore.path
      },
    },
  })

  const connection = createConnectionSync({
    status: serverSDK.connection.status,
    invalidate: () => {
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === serverSDK.scope,
        refetchType: "none",
      })
    },
    // The first `connected` status enables the bootstrap query, which loads on its own. Once an earlier stream
    // reported `connected`, a fetch it started may still be running and may have read nothing, so going live replaces
    // it rather than joining it.
    connected: (info) => {
      if (info.restart) void bootstrap.refetch({ cancelRefetch: true })
    },
  })

  // Observes the list the bootstrap loads without fetching it again, so readers can tell "no projects" from "not loaded".
  const projectsQuery = useQuery(() => ({
    ...loadProjectsQuery(serverSDK.scope, serverSDK.api.zone),
    enabled: false,
  }))

  const refreshProjects = () =>
    loadProjects({ scope: serverSDK.scope, zones: serverSDK.api.zone, setGlobalStore, queryClient })

  const unsub = serverSDK.event.listen((event) => {
    connection.handleEvent({ type: event.type })

    if (!event.zone && (event.type === "config.updated" || event.type === "agent.updated")) bootstrap.refetch()
  })

  onCleanup(unsub)

  const projectApi = {
    ready: () => projectsQuery.isSuccess,
    refresh: refreshProjects,
    meta(zone: string, patch: ProjectMeta, directory = `/home/${zone}`) {
      children.projectMeta(zone, patch, directory)
    },
  }

  const updateConfigMutation = useMutation(() => ({
    mutationFn: async (config: Config) => {
      // TODO: Restore config updates when the V2 client exposes a config API.
      // await serverSDK.api.experimental.config.update({ config })
      throw new Error(`Config updates are unavailable: ${Object.keys(config).length} fields were not saved`)
    },
    onSuccess: () => {
      bootstrap.refetch()
      data.provider.invalidate()
      data.model.invalidate()
      void Promise.all([data.provider.sync(), data.model.sync()])
    },
  }))

  return {
    data: globalStore,
    set: setGlobalStore,
    child: children.child,
    // bootstrap,
    updateConfig: updateConfigMutation.mutateAsync,
    project: projectApi,
  }
}

export function createServerSyncContext(serverSDK: ServerSDK, data: Data) {
  return createServerSyncContextInner(serverSDK, data)
}

export type ServerSync = ReturnType<typeof createServerSyncContext>
