import { useData } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { normalizeProviderList } from "@/runtime/server/global-sync/utils"
import { Iterable, pipe } from "effect"
import { createEffect, createMemo, onCleanup, type Accessor } from "solid-js"
import type { ProviderListResponse } from "@/runtime/server/types"
import type { ZoneRef } from "@zonecode/client/promise"
import { useIntegrations } from "./integrations"
import { popularProviders } from "./order"
import { retryCatalog } from "./retry"

export { popularProviders } from "./order"

const emptyProviderCatalog: ProviderListResponse = { all: new Map(), connected: [], default: {} }

const popularProviderSet = new Set(popularProviders)

export function useProviders(ref: Accessor<ZoneRef | undefined>) {
  const data = useData()
  const sdk = useServerSDK()

  createEffect(() => {
    if (sdk.connection.status() !== "connected") return
    const current = ref()
    onCleanup(
      retryCatalog({
        connected: () => sdk.connection.status() === "connected",
        load: async () => {
          if (!current) await data.location.syncInfo()
          const resolved = current ?? data.location.default()
          await Promise.all([data.location.provider.sync(resolved), data.location.model.sync(resolved)])
        },
      }),
    )
  })
  const integrations = useIntegrations(ref)

  const providers = createMemo(() => {
    const current = ref()
    const provider = data.location.provider.list(current)
    const model = data.location.model.list(current)

    if (!provider || !model) return emptyProviderCatalog

    return normalizeProviderList(provider, model)
  })

  const ready = () => {
    const current = ref()

    return data.location.provider.list(current) !== undefined && data.location.model.list(current) !== undefined
  }

  return {
    ready,
    all: () => providers().all,
    default: () => providers().default,
    // V2 servers list only available providers, so the connectable catalog
    // comes from the integration list, with the provider catalog as fallback.
    popular: () => {
      const catalog = integrations
        .list()
        .filter((integration) => popularProviderSet.has(integration.id))
        .map((integration) => ({ id: integration.id, name: integration.name }))

      const seen = new Set(catalog.map((integration) => integration.id))

      return pipe(
        providers().all,
        Iterable.map(([, p]) => p),
        Iterable.filter((p) => popularProviderSet.has(p.id) && !seen.has(p.id)),
        Iterable.map((p) => ({ id: p.id, name: p.name })),
        (v) => [...catalog, ...v],
      )
    },
    connected: () => {
      const connected = new Set(providers().connected)

      return pipe(
        providers().all,
        Iterable.map(([, p]) => p),
        Iterable.filter((p) => connected.has(p.id)),
        (v) => Array.from(v),
      )
    },
    // Any stored or detected connection, or a provider with models beyond the keyless ZoneCode catalog.
    // Undefined until both catalogs load, so callers never mistake loading for a first run.
    anyConnection: () => {
      if (!integrations.ready() || !ready()) return undefined

      if (integrations.list().some((integration) => integration.connections.length > 0)) return true

      return providers().connected.some(
        (id) => id !== "opencode" && Object.keys(providers().all.get(id)?.models ?? {}).length > 0,
      )
    },
    paid: () => {
      const connected = new Set(providers().connected)

      const paid = [
        ...Iterable.filter(
          providers().all,
          ([id]) =>
            connected.has(id) &&
            (id !== "opencode" || Object.values(providers().all.get(id)?.models ?? {}).some((m) => m.cost?.input)),
        ),
      ]

      return paid
    },
  }
}
