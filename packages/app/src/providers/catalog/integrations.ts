import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { createEffect, type Accessor } from "solid-js"
import type { ZoneRef } from "@zonecode/client/promise"

export function useIntegrations(_ref?: Accessor<ZoneRef | undefined>) {
  const serverSDK = useServerSDK()
  const data = useData()

  createEffect(() => {
    if (serverSDK.connection.status() !== "connected") return
    void data.integration.sync().catch(() => undefined)
  })

  return {
    ready: () => data.integration.list() !== undefined,
    list: () => data.integration.list() ?? [],
  }
}
