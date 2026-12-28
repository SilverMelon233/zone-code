import { createSimpleContext } from "@zonecode/ui/context"
import type { ZoneRef } from "@zonecode/client/promise"
import { type Accessor, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { type ZoneEventContext, useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import {
  createZoneSyncState,
  missingZone,
  transitionZoneSync,
  type ZoneSyncEffect,
  type ZoneSyncEvent,
} from "./zone-machine"

export type Zone = ZoneEventContext & {
  readonly ref: ZoneRef
  readonly current: ReturnType<ReturnType<typeof useData>["zone"]["info"]>
  /** Set only when the server reports that this exact zone's folder does not exist. */
  readonly missing: ZoneRef | undefined
}

const context = createSimpleContext({
  name: "Zone",
  init: (props: { zone: string }) => {
    const serverSDK = useServerSDK()
    const data = useData()

    const ref = createMemo<ZoneRef>(
      () => ({
        zone: props.zone,
        directory: `/home/${props.zone}`,
      }),
    )

    const current = createMemo(() => data.zone.info(ref()))
    const connected = createMemo(() => serverSDK.connection.status() === "connected")
    const [syncState, setSyncState] = createSignal(createZoneSyncState(untrack(ref)))
    let timer: ReturnType<typeof setTimeout> | undefined

    function dispatch(event: ZoneSyncEvent) {
      const next = transitionZoneSync(untrack(syncState), event)
      setSyncState(next.state)
      next.effects.forEach(perform)
    }

    function perform(effect: ZoneSyncEffect) {
      clearTimeout(timer)
      if (effect.type === "timer.clear") return
      if (effect.type === "retry") {
        timer = setTimeout(() => dispatch({ type: "retry.due", attempt: effect.attempt }), effect.delay)
        return
      }
      timer = setTimeout(() => dispatch({ type: "sync.timed-out", attempt: effect.attempt }), effect.timeout)
      void data.zone
        .sync(effect.zone)
        .then(
          () => dispatch({ type: "sync.succeeded", attempt: effect.attempt }),
          () => dispatch({ type: "sync.failed", attempt: effect.attempt }),
        )
    }

    createEffect(() => {
      const event = { type: "target.updated", zone: ref(), connected: connected() } as const
      untrack(() => dispatch(event))
    })
    onCleanup(() => dispatch({ type: "disposed" }))
    const missing = createMemo(() => missingZone(syncState(), ref()))

    const zone = createMemo(() =>
      serverSDK.ensureDirSdkContext({
        zone: current()?.zone ?? ref().zone,
        directory: current()?.directory ?? ref().directory,
      }),
    )

    return createMemo<Zone>(() => ({
      ...zone(),
      ref: ref(),
      current: current(),
      missing: missing(),
    }))
  },
})

export const useZone: () => Accessor<Zone> = context.use
export const ZoneProvider = context.provider
/** Provides a resolved zone without syncing it, e.g. the one a detached view keeps while another is selected. */
export const ZoneContext = context.context
