import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { createEffect, type Accessor } from "solid-js"
import type { ZoneRef } from "@zonecode/client/promise"

export function useIntegrations(ref: Accessor<ZoneRef | undefined>) {
  const serverSDK = useServerSDK()
  const data = useData()

  createEffect(() => {
    if (serverSDK.connection.status() !== "connected") return
    const current = ref()
    void (async () => {
      if (!current) await data.location.syncInfo()
      await data.location.integration.sync(current ?? data.location.default())
    })().catch(() => undefined)
  })

  const location = () => ref()

  return {
    ready: () => data.location.integration.list(location()) !== undefined,
    list: () => data.location.integration.list(location()) ?? [],
  }
}
