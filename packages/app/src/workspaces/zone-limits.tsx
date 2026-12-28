import { Button } from "@zonecode/ui/button"
import { TextInput } from "@zonecode/ui/text-input"
import { createResource, createSignal, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"

const GIB = 1024 * 1024 * 1024
const MIB = 1024 * 1024

export type ZoneLimitsInfo = {
  readonly name: string
  readonly home: string
  readonly workspaceID: string
  readonly memoryMax: number
  readonly cpuMax: number
  readonly pidsMax: number
  readonly proxy: string
}

const toMib = (bytes: number) => (bytes > 0 ? Math.round(bytes / MIB) : 0)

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


/** Memory steps in MiB. */
export const ZONE_MEMORY_STEPS = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 0]
export const ZONE_CPU_STEPS = [0.1, 0.2, 0.5, 1, 2, 4, 8, 16, 0]
export const ZONE_PIDS_STEPS = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 0]

export function formatZoneMemoryStep(language: ReturnType<typeof useLanguage>, mib: number) {
  if (mib <= 0) return language.t("zone.limits.unlimited")
  if (mib >= 1024) return `${mib / 1024} GiB`
  return `${mib} MiB`
}

export function nearestStepIndex(steps: readonly number[], value: number) {
  let best = 0
  let distance = Infinity
  steps.forEach((step, index) => {
    const next = Math.abs(step - value)
    if (next < distance) {
      distance = next
      best = index
    }
  })
  return best
}

export function ZoneStepSlider(props: {
  dataAction: string
  label: string
  hint: string
  steps: readonly number[]
  value: number
  disabled?: boolean
  format?: (value: number) => string
  onChange: (value: number) => void
}) {
  const language = useLanguage()
  const index = () => nearestStepIndex(props.steps, props.value)
  const label = (value: number) =>
    props.format ? props.format(value) : value <= 0 ? language.t("zone.limits.unlimited") : String(value)

  return (
    <label class="flex min-w-0 flex-col gap-1.5">
      <span class="flex items-baseline justify-between gap-2">
        <span class="text-11-regular text-v2-text-text-muted">
          {props.label} · {props.hint}
        </span>
        <span class="text-12-medium tabular-nums text-v2-text-text-base" data-slot="zone-step-value">
          {label(props.steps[index()] ?? 0)}
        </span>
      </span>
      <input
        data-action={props.dataAction}
        type="range"
        class="zone-step-slider w-full"
        min="0"
        max={String(props.steps.length - 1)}
        step="1"
        value={index()}
        disabled={props.disabled}
        aria-label={props.label}
        aria-valuetext={label(props.steps[index()] ?? 0)}
        onInput={(event) => props.onChange(props.steps[Number(event.currentTarget.value)] ?? 0)}
      />
    </label>
  )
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

  const [memory, setMemory] = createSignal<number>(0)
  const [cpu, setCpu] = createSignal<number>(0)
  const [pids, setPids] = createSignal<number>(0)
  const [proxy, setProxy] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()
  const [saved, setSaved] = createSignal(false)

  const sync = () => {
    const z = zone()
    if (!z) return
    setMemory(toMib(z.memoryMax))
    setCpu(z.cpuMax)
    setPids(z.pidsMax)
    setProxy(z.proxy ?? "")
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
    const memMib = memory()
    const cpuValue = cpu()
    const pidsValue = pids()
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
        memoryMax: Math.round(memMib * MIB),
        cpuMax: cpuValue,
        pidsMax: Math.round(pidsValue),
      })
      await serverCtx.sdk.api.zone.updateProxy({ name: z.name, proxy: proxy().trim() })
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
            <div class="flex flex-col gap-4">
              <ZoneStepSlider
                dataAction="zone-quota-memory"
                label={language.t("zone.limits.memory")}
                hint={language.t("zone.limits.memoryHint")}
                steps={ZONE_MEMORY_STEPS}
                value={memory()}
                disabled={busy()}
                format={(value) => formatZoneMemoryStep(language, value)}
                onChange={(value) => {
                  setMemory(value)
                  setError(undefined)
                  setSaved(false)
                }}
              />
              <ZoneStepSlider
                dataAction="zone-quota-cpu"
                label={language.t("zone.limits.cpu")}
                hint={language.t("zone.limits.cpuHint")}
                steps={ZONE_CPU_STEPS}
                value={cpu()}
                disabled={busy()}
                format={(value) => (value <= 0 ? language.t("zone.limits.unlimited") : `${value} ${language.t("zone.limits.cpuUnit")}`)}
                onChange={(value) => {
                  setCpu(value)
                  setError(undefined)
                  setSaved(false)
                }}
              />
              <ZoneStepSlider
                dataAction="zone-quota-pids"
                label={language.t("zone.limits.pids")}
                hint={language.t("zone.limits.pidsHint")}
                steps={ZONE_PIDS_STEPS}
                value={pids()}
                disabled={busy()}
                onChange={(value) => {
                  setPids(value)
                  setError(undefined)
                  setSaved(false)
                }}
              />
              <label class="flex min-w-0 flex-col gap-1.5">
                <span class="text-11-regular text-v2-text-text-muted">
                  {language.t("zone.proxy.label")} · {language.t("zone.proxy.hint")}
                </span>
                <TextInput
                  data-action="zone-quota-proxy"
                  type="text"
                  appearance="base"
                  value={proxy()}
                  placeholder={language.t("zone.proxy.placeholder")}
                  disabled={busy()}
                  aria-label={language.t("zone.proxy.label")}
                  onInput={(event) => {
                    setProxy(event.currentTarget.value)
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
