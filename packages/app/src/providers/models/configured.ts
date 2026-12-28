import { createEffect, createMemo, on } from "solid-js"
import { useData } from "@/runtime/server/current"
import { useZone } from "@/workspaces/zone"
import { useServerSDK } from "@/runtime/server/client"

export function useConfiguredModel() {
  const data = useData()
  const zone = useZone()
  const server = useServerSDK()
  createEffect(
    on(
      () => [zone().ref.directory, server.connection.status()] as const,
      () => {
        void data.config.sync().catch(() => undefined)
      },
    ),
  )
  const documents = () => data.config.list()

  const model = createMemo(() => {
    const entry = documents()?.findLast((entry) => entry.type === "document" && entry.info.model !== undefined)
    const model = entry?.type === "document" ? entry.info.model : undefined

    if (!model) return

    if (typeof model !== "string") return { providerID: model.providerID, modelID: model.model, variant: model.variant }
    const [providerID, ...parts] = model.split("/")

    return { providerID, modelID: parts.join("/"), variant: undefined }
  })

  return Object.assign(model, { ready: () => documents() !== undefined })
}
