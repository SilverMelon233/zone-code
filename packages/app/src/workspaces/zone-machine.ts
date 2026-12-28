import type { ZoneRef } from "@zonecode/client/promise"

export const ZONE_SYNC_RETRIES = 2
export const ZONE_SYNC_RETRY_DELAY = 500
export const ZONE_SYNC_TIMEOUT = 30_000

export type ZoneSyncState =
  | { readonly status: "idle"; readonly attempt: number; readonly zone: ZoneRef }
  | {
      readonly status: "syncing"
      readonly attempt: number
      readonly retries: number
      readonly zone: ZoneRef
      readonly missing: boolean
    }
  | {
      readonly status: "waiting-retry"
      readonly attempt: number
      readonly retries: number
      readonly zone: ZoneRef
      readonly missing: boolean
    }
  | { readonly status: "synced"; readonly attempt: number; readonly zone: ZoneRef }
  | { readonly status: "missing"; readonly attempt: number; readonly zone: ZoneRef }
  | { readonly status: "failed"; readonly attempt: number; readonly zone: ZoneRef }
  | { readonly status: "disposed" }

export type ZoneSyncEvent =
  | { readonly type: "target.updated"; readonly zone: ZoneRef; readonly connected: boolean }
  | { readonly type: "sync.succeeded"; readonly attempt: number }
  | { readonly type: "sync.failed"; readonly attempt: number }
  | { readonly type: "sync.timed-out"; readonly attempt: number }
  | { readonly type: "retry.due"; readonly attempt: number }
  | { readonly type: "disposed" }

export type ZoneSyncEffect =
  | { readonly type: "sync"; readonly attempt: number; readonly zone: ZoneRef; readonly timeout: number }
  | { readonly type: "retry"; readonly attempt: number; readonly delay: number }
  | { readonly type: "timer.clear" }

export type ZoneSyncTransition = {
  readonly state: ZoneSyncState
  readonly effects: readonly ZoneSyncEffect[]
}

export function createZoneSyncState(zone: ZoneRef): ZoneSyncState {
  return { status: "idle", attempt: 0, zone }
}

export function transitionZoneSync(state: ZoneSyncState, event: ZoneSyncEvent): ZoneSyncTransition {
  if (state.status === "disposed") return unchanged(state)
  if (event.type === "disposed") return { state: { status: "disposed" }, effects: clearTimer(state) }
  if (event.type === "target.updated") return targetUpdated(state, event)
  if (event.attempt !== state.attempt) return unchanged(state)
  if (event.type === "retry.due") {
    if (state.status !== "waiting-retry") return unchanged(state)
    return {
      state: { ...state, status: "syncing" },
      effects: [{ type: "sync", attempt: state.attempt, zone: state.zone, timeout: ZONE_SYNC_TIMEOUT }],
    }
  }
  if (state.status !== "syncing") return unchanged(state)
  if (event.type === "sync.succeeded") return settle(state, "synced")
  if (state.retries < ZONE_SYNC_RETRIES)
    return {
      state: { ...state, status: "waiting-retry", attempt: state.attempt + 1, retries: state.retries + 1 },
      effects: [{ type: "retry", attempt: state.attempt + 1, delay: ZONE_SYNC_RETRY_DELAY * 2 ** state.retries }],
    }
  return settle(state, state.missing ? "missing" : "failed")
}

export function sameZoneRef(a: ZoneRef, b: ZoneRef) {
  return a.zone === b.zone
}

export function missingZone(state: ZoneSyncState, current: ZoneRef) {
  if (state.status === "disposed" || !sameZoneRef(state.zone, current)) return
  if (state.status === "missing") return state.zone
  if ((state.status === "syncing" || state.status === "waiting-retry") && state.missing) return state.zone
}

function targetUpdated(
  state: Exclude<ZoneSyncState, { status: "disposed" }>,
  event: Extract<ZoneSyncEvent, { type: "target.updated" }>,
): ZoneSyncTransition {
  const attempt = state.attempt + 1
  if (!sameZoneRef(state.zone, event.zone)) {
    if (!event.connected) return { state: { status: "idle", attempt, zone: event.zone }, effects: clearTimer(state) }
    return sync(event.zone, attempt, false)
  }
  if (event.connected) {
    if (state.status === "idle") return sync(state.zone, attempt, false)
    if (state.status === "missing") return sync(state.zone, attempt, true)
    return unchanged(state)
  }
  if (state.status === "idle" || state.status === "missing") return unchanged(state)
  if ((state.status === "syncing" || state.status === "waiting-retry") && state.missing)
    return { state: { status: "missing", attempt, zone: state.zone }, effects: clearTimer(state) }
  return { state: { status: "idle", attempt, zone: state.zone }, effects: clearTimer(state) }
}

function sync(zone: ZoneRef, attempt: number, missing: boolean): ZoneSyncTransition {
  return {
    state: { status: "syncing", attempt, retries: 0, zone, missing },
    effects: [{ type: "sync", attempt, zone, timeout: ZONE_SYNC_TIMEOUT }],
  }
}

function settle(
  state: Extract<ZoneSyncState, { status: "syncing" }>,
  status: "synced" | "missing" | "failed",
): ZoneSyncTransition {
  return { state: { status, attempt: state.attempt, zone: state.zone }, effects: [{ type: "timer.clear" }] }
}

function clearTimer(state: ZoneSyncState): ZoneSyncEffect[] {
  return state.status === "syncing" || state.status === "waiting-retry" ? [{ type: "timer.clear" }] : []
}

function unchanged(state: ZoneSyncState): ZoneSyncTransition {
  return { state, effects: [] }
}
