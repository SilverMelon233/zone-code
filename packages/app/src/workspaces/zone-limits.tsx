import { Button } from "@zonecode/ui/button"
import { useDialog } from "@zonecode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@zonecode/ui/dialog"
import { Icon } from "@zonecode/ui/icon"
import { TextInput } from "@zonecode/ui/text-input"
import { createResource, For, Show } from "solid-js"
import { createSignal } from "solid-js"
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

function formatMemory(language: ReturnType<typeof useLanguage>, bytes: number) {
  if (bytes <= 0) return language.t("zone.limits.unlimited")
  const gib = bytes / GIB
  return Number.isInteger(gib) ? `${gib} GiB` : `${Math.round(gib * 100) / 100} GiB`
}

function formatCount(language: ReturnType<typeof useLanguage>, value: number) {
  return value <= 0 ? language.t("zone.limits.unlimited") : String(value)
}

function parsePositive(value: string | undefined) {
  const raw = (value ?? "").trim()
  if (!raw) return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return Number.NaN
  return n
}

/**
 * Settings panel: shows every zone with its CPU / memory / PID quotas and lets the user change them.
 * Uses zonecode's `/api/zone` (backed by zone-daemon) and applies changes through cgroup v2.
 */
export function ZoneLimitsSection(props: { server: ServerConnection.Any }) {
  const language = useLanguage()
  const global = useGlobal()
  const dialog = useDialog()

  const ctx = () => global.serverCtx(ServerConnection.key(props.server))

  const [zones, { refetch }] = createResource(
    () => ctx(),
    async (ctx) => {
      const list = await ctx.sdk.api.zone.list().catch(() => [])
      return list.toSorted((a, b) => a.name.localeCompare(b.name))
    },
    { initialValue: [] as ZoneLimitsInfo[] },
  )

  const openEdit = (zone: ZoneLimitsInfo) => {
    const id = `zone-limits:${zone.name}`
    void dialog.show(
      () => (
        <EditZoneLimitsDialog
          server={props.server}
          zone={zone}
          onSaved={() => {
            dialog.close(id)
            void refetch()
          }}
        />
      ),
      undefined,
      id,
    )
  }

  return (
    <section data-component="zone-limits" class="flex flex-col gap-3">
      <div class="flex min-w-0 flex-col gap-1">
        <h3 class="text-13-medium text-v2-text-text-base">{language.t("zone.limits.title")}</h3>
        <span class="text-11-regular text-v2-text-text-muted">{language.t("zone.limits.description")}</span>
      </div>
      <div role="list" class="settings-project-list">
        <Show
          when={zones().length > 0}
          fallback={<div class="py-6 text-center text-12-regular text-v2-text-text-muted">{language.t("common.loading")}</div>}
        >
          <For each={zones()}>
            {(zone) => (
              <div
                role="listitem"
                data-component="zone-limit-row"
                data-zone={zone.name}
                class="settings-project-card flex min-w-0 items-center gap-3"
              >
                <Icon name="folder" class="shrink-0 text-v2-icon-icon-muted" />
                <div class="flex min-w-0 flex-1 flex-col">
                  <bdi class="truncate text-[13px] font-[530] leading-5 text-v2-text-text-base">{zone.name}</bdi>
                  <span class="truncate text-11-regular text-v2-text-text-muted">{zone.home}</span>
                </div>
                <div class="flex shrink-0 items-center gap-3 text-12-regular text-v2-text-text-muted">
                  <span data-slot="zone-limit-memory" title={language.t("zone.limits.memory")}>
                    {language.t("zone.limits.memory")}: {formatMemory(language, zone.memoryMax)}
                  </span>
                  <span data-slot="zone-limit-cpu" title={language.t("zone.limits.cpu")}>
                    {language.t("zone.limits.cpu")}: {formatCount(language, zone.cpuMax)}
                  </span>
                  <span data-slot="zone-limit-pids" title={language.t("zone.limits.pids")}>
                    {language.t("zone.limits.pids")}: {formatCount(language, zone.pidsMax)}
                  </span>
                </div>
                <Button
                  variant="ghost-muted"
                  size="small"
                  data-action="zone-limits-edit"
                  onClick={() => openEdit(zone)}
                >
                  {language.t("zone.limits.edit")}
                </Button>
              </div>
            )}
          </For>
        </Show>
      </div>
    </section>
  )
}

function EditZoneLimitsDialog(props: { server: ServerConnection.Any; zone: ZoneLimitsInfo; onSaved: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const global = useGlobal()
  const [memory, setMemory] = createSignal(String(toGib(props.zone.memoryMax)))
  const [cpu, setCpu] = createSignal(String(props.zone.cpuMax))
  const [pids, setPids] = createSignal(String(props.zone.pidsMax))
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const save = async (event?: Event) => {
    event?.preventDefault()
    if (busy()) return
    const memGiB = parsePositive(memory())
    const cpuValue = parsePositive(cpu())
    const pidsValue = parsePositive(pids())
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
    const ctx = global.serverCtx(ServerConnection.key(props.server))
    if (!ctx) {
      setError(language.t("common.requestFailed"))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      await ctx.sdk.api.zone.updateLimits({
        name: props.zone.name,
        memoryMax: Math.round(memGiB * GIB),
        cpuMax: cpuValue,
        pidsMax: Math.round(pidsValue),
      })
      showToast({ title: language.t("zone.limits.saved"), description: props.zone.name })
      props.onSaved()
    } catch (cause) {
      setError(formatServerError(cause, language.t, language.t("zone.limits.saveFailed")))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup title={language.t("zone.limits.editTitle", { name: props.zone.name })} />
      </DialogHeader>
      <form onSubmit={save}>
        <DialogBody class="flex w-full min-w-0 flex-col gap-3 px-4 pt-4 pb-2">
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-12-regular text-v2-text-text-muted">
              {language.t("zone.limits.memory")} · {language.t("zone.limits.memoryHint")}
            </span>
            <TextInput
              autofocus
              type="number"
              min="0"
              step="0.1"
              value={memory()}
              disabled={busy()}
              onInput={(event) => {
                setMemory(event.currentTarget.value)
                setError(undefined)
              }}
            />
          </label>
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-12-regular text-v2-text-text-muted">
              {language.t("zone.limits.cpu")} · {language.t("zone.limits.cpuHint")}
            </span>
            <TextInput
              type="number"
              min="0"
              step="0.1"
              value={cpu()}
              disabled={busy()}
              onInput={(event) => {
                setCpu(event.currentTarget.value)
                setError(undefined)
              }}
            />
          </label>
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-12-regular text-v2-text-text-muted">
              {language.t("zone.limits.pids")} · {language.t("zone.limits.pidsHint")}
            </span>
            <TextInput
              type="number"
              min="0"
              step="1"
              value={pids()}
              disabled={busy()}
              onInput={(event) => {
                setPids(event.currentTarget.value)
                setError(undefined)
              }}
            />
          </label>
          <Show when={error()}>
            <span class="text-12-regular text-v2-state-fg-danger" role="alert">
              {error()}
            </span>
          </Show>
        </DialogBody>
        <DialogFooter>
          <Button variant="neutral" disabled={busy()} onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant="contrast" disabled={busy()}>
            {language.t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
