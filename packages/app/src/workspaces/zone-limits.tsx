import { Button } from "@zonecode/ui/button"
import { TextInput } from "@zonecode/ui/text-input"
import { createResource, createSignal, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"

const GIB = 1024 * 1024 * 1024

export type ZoneLimitsInfo = {
  readonly name: string
  readonly home: string
  readonly workspaceID: string
  readonly memoryMax: number
  readonly cpuMax: number
  readonly pidsMax: number
}

const toGib = (bytes: number) => (bytes > 0 ? Math.round((bytes / GIB) * 100) / 100 : 0)

export function formatZoneMemory(language: ReturnType<typeof useLanguage>, bytes: number) {
  if (bytes <= 0) return language.t("zone.limits.unlimited")
  const gib = bytes / GIB
  return Number.isInteger(gib) ? `${gib} GiB` : `${Math.round(gib * 100) / 100} GiB`
}

export function formatZoneCount(language: ReturnType<typeof useLanguage>, value: number) {
  return value <= 0 ? language.t("zone.limits.unlimited") : String(value)
}

export function parseZoneLimit(value: string | undefined) {
  const raw = (value ?? "").trim()
  if (!raw) return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return Number.NaN
  return n
}

/** Returns the zone name for a `/home/<zone>` project path, if it is one. */
export function zoneNameFromHome(home: string) {
  return /^\/home\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/?$/.exec(home)?.[1]
}

/**
 * Inline quota editor shown in the zone's edit page. Applies CPU / memory / PID limits immediately through
 * zone-daemon (cgroup v2) via zonecode's `/api/zone/:name/limits`.
 */
export function ZoneQuotaEditor(props: { server: ServerConnection.Any; zoneName: string }) {
  const language = useLanguage()
  const global = useGlobal()
  const ctx = () => global.serverCtx(ServerConnection.key(props.server))

  const [zone, { refetch }] = createResource(
    () => [ctx(), props.zoneName] as const,
    async ([ctx, name]) => {
      if (!ctx) return undefined
      const list = await ctx.sdk.api.zone.list().catch(() => [])
      return list.find((item) => item.name === name)
    },
    { initialValue: undefined as ZoneLimitsInfo | undefined },
  )

  const [memory, setMemory] = createSignal<string>()
  const [cpu, setCpu] = createSignal<string>()
  const [pids, setPids] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()
  const [saved, setSaved] = createSignal(false)

  const sync = () => {
    const z = zone()
    if (!z) return
    setMemory(String(toGib(z.memoryMax)))
    setCpu(String(z.cpuMax))
    setPids(String(z.pidsMax))
  }

  // Fill the inputs whenever the zone loads or refetches.
  let filledFor: ZoneLimitsInfo | undefined
  const current = () => {
    const z = zone()
    if (z && z !== filledFor) {
      filledFor = z
      sync()
    }
    return z
  }

  const save = async (event?: Event) => {
    event?.preventDefault()
    if (busy()) return
    const z = current()
    if (!z) return
    const memGiB = parseZoneLimit(memory())
    const cpuValue = parseZoneLimit(cpu())
    const pidsValue = parseZoneLimit(pids())
    if (
      memGiB === undefined ||
      cpuValue === undefined ||
      pidsValue === undefined ||
      Number.isNaN(memGiB) ||
      Number.isNaN(cpuValue) ||
      Number.isNaN(pidsValue)
    ) {
      setError(language.t("zone.limits.invalid"))
      return
    }
    const serverCtx = ctx()
    if (!serverCtx) {
      setError(language.t("common.requestFailed"))
      return
    }
    setBusy(true)
    setError(undefined)
    setSaved(false)
    try {
      await serverCtx.sdk.api.zone.updateLimits({
        name: z.name,
        memoryMax: Math.round(memGiB * GIB),
        cpuMax: cpuValue,
        pidsMax: Math.round(pidsValue),
      })
      setSaved(true)
      showToast({ title: language.t("zone.limits.saved"), description: z.name })
      filledFor = undefined
      await refetch()
    } catch (cause) {
      setError(formatServerError(cause, language.t, language.t("zone.limits.saveFailed")))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form data-component="zone-quota-editor" onSubmit={save} class="flex min-w-0 flex-col gap-3">
      <Show
        when={current()}
        fallback={<span class="text-12-regular text-v2-text-text-muted">{language.t("zone.limits.zoneMissing")}</span>}
      >
        {(z) => (
          <>
            <div class="grid grid-cols-3 gap-2">
              <label class="flex min-w-0 flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-muted">
                  {language.t("zone.limits.memory")} · {language.t("zone.limits.memoryHint")}
                </span>
                <TextInput
                  data-action="zone-quota-memory"
                  type="number"
                  min="0"
                  step="0.1"
                  value={memory() ?? ""}
                  disabled={busy()}
                  onInput={(event) => {
                    setMemory(event.currentTarget.value)
                    setError(undefined)
                    setSaved(false)
                  }}
                />
              </label>
              <label class="flex min-w-0 flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-muted">
                  {language.t("zone.limits.cpu")} · {language.t("zone.limits.cpuHint")}
                </span>
                <TextInput
                  data-action="zone-quota-cpu"
                  type="number"
                  min="0"
                  step="0.1"
                  value={cpu() ?? ""}
                  disabled={busy()}
                  onInput={(event) => {
                    setCpu(event.currentTarget.value)
                    setError(undefined)
                    setSaved(false)
                  }}
                />
              </label>
              <label class="flex min-w-0 flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-muted">
                  {language.t("zone.limits.pids")} · {language.t("zone.limits.pidsHint")}
                </span>
                <TextInput
                  data-action="zone-quota-pids"
                  type="number"
                  min="0"
                  step="1"
                  value={pids() ?? ""}
                  disabled={busy()}
                  onInput={(event) => {
                    setPids(event.currentTarget.value)
                    setError(undefined)
                    setSaved(false)
                  }}
                />
              </label>
            </div>
            <Show when={error()}>
              <span class="text-12-regular text-v2-state-fg-danger" role="alert">
                {error()}
              </span>
            </Show>
            <div class="flex items-center gap-2">
              <Button type="submit" variant="contrast" size="small" disabled={busy()}>
                {language.t("zone.limits.save")}
              </Button>
              <Show when={saved()}>
                <span class="text-12-regular text-v2-text-text-muted" role="status">
                  {language.t("zone.limits.saved")}
                </span>
              </Show>
              <span class="ms-auto text-11-regular text-v2-text-text-muted">
                {z().home}
              </span>
            </div>
          </>
        )}
      </Show>
    </form>
  )
}
