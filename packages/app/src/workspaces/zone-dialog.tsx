import { Button } from "@zonecode/ui/button"
import { useDialog } from "@zonecode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@zonecode/ui/dialog"
import { TextInput } from "@zonecode/ui/text-input"
import { formatZoneMemoryStep, ZONE_CPU_STEPS, ZONE_MEMORY_STEPS, ZONE_PIDS_STEPS, ZoneStepSlider } from "./zone-limits"
import { uuid } from "@zonecode/util/uuid"
import { createSignal, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { formatServerError } from "@/runtime/server/errors"

/** Zone names are lowercase DNS labels, at most 63 characters, with no `--`. */
export const ZONE_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export function zoneNameError(name: string) {
  const value = name.trim()
  if (!value) return "name"
  if (value !== value.toLowerCase() || !ZONE_NAME_PATTERN.test(value) || value.includes("--")) return "invalid"
  return undefined
}

export type CreatedZone = {
  readonly name: string
  readonly home: string
  readonly workspaceID: string
  readonly memoryMax?: number
  readonly cpuMax?: number
  readonly pidsMax?: number
  readonly proxy?: string
}

const MIB = 1024 * 1024


/**
 * Opens the "new zone" dialog for a server. Every project is a new zone: zone-daemon creates it at
 * /home/<name>, and zonecode never turns its own filesystem into a project.
 */
export function useCreateZone() {
  const dialog = useDialog()

  return (input: {
    server: ServerConnection.Any
    title?: string
    onCreated: (zone: CreatedZone) => void | Promise<void>
  }) => {
    const id = uuid()
    void dialog.show(
      () => (
        <CreateZoneDialog
          server={input.server}
          title={input.title}
          onCreated={(zone) => {
            dialog.close(id)
            void input.onCreated(zone)
          }}
        />
      ),
      undefined,
      id,
    )
  }
}

function CreateZoneDialog(props: {
  server: ServerConnection.Any
  title?: string
  onCreated: (zone: CreatedZone) => void | Promise<void>
}) {
  const dialog = useDialog()
  const global = useGlobal()
  const language = useLanguage()
  const [name, setName] = createSignal("")
  const [memory, setMemory] = createSignal<number | undefined>(undefined)
  const [cpu, setCpu] = createSignal<number | undefined>(undefined)
  const [pids, setPids] = createSignal<number | undefined>(undefined)
  const [proxy, setProxy] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()

  const submit = async (event?: Event) => {
    event?.preventDefault()
    if (busy()) return
    const value = name().trim().toLowerCase()
    const invalid = zoneNameError(value)
    if (invalid) {
      setError(
        invalid === "name"
          ? language.t("workspace.zone.name.required")
          : language.t("workspace.zone.name.invalid"),
      )
      return
    }
    const memMib = memory()
    const cpuValue = cpu()
    const pidsValue = pids()
    const ctx = global.serverCtx(ServerConnection.key(props.server))
    if (!ctx) {
      setError(language.t("common.requestFailed"))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const zone = await ctx.sdk.api.zone.create({
        name: value,
        ...(memMib === undefined ? {} : { memoryMax: Math.round(memMib * MIB) }),
        ...(cpuValue === undefined ? {} : { cpuMax: cpuValue }),
        ...(pidsValue === undefined ? {} : { pidsMax: Math.round(pidsValue) }),
        ...(proxy().trim() ? { proxy: proxy().trim() } : {}),
      })
      await props.onCreated(zone)
    } catch (cause) {
      setError(formatServerError(cause, language.t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup title={props.title ?? language.t("workspace.zone.create.title")} />
      </DialogHeader>
      <form onSubmit={submit}>
        <DialogBody class="flex w-full min-w-0 flex-col gap-3 px-4 pt-4 pb-2">
          <TextInput
            autofocus
            appearance="large"
            value={name()}
            placeholder={language.t("workspace.zone.create.placeholder")}
            aria-label={language.t("workspace.zone.create.placeholder")}
            disabled={busy()}
            invalid={!!error()}
            onInput={(event) => {
              setName(event.currentTarget.value)
              setError(undefined)
            }}
          />
          <div class="mt-1 flex min-w-0 flex-col gap-2 border-t border-v2-border-border-base pt-3">
            <span class="text-12-regular text-v2-text-text-muted">{language.t("workspace.zone.create.advanced")}</span>
            <div class="flex flex-col gap-4">
              <ZoneStepSlider
                dataAction="zone-create-memory"
                label={language.t("zone.limits.memory")}
                hint={language.t("zone.limits.memoryHint")}
                steps={ZONE_MEMORY_STEPS}
                value={memory() ?? 0}
                disabled={busy()}
                format={(value) => formatZoneMemoryStep(language, value)}
                onChange={(value) => {
                  setMemory(value || undefined)
                  setError(undefined)
                }}
              />
              <ZoneStepSlider
                dataAction="zone-create-cpu"
                label={language.t("zone.limits.cpu")}
                hint={language.t("zone.limits.cpuHint")}
                steps={ZONE_CPU_STEPS}
                value={cpu() ?? 0}
                disabled={busy()}
                format={(value) => (value <= 0 ? language.t("zone.limits.unlimited") : `${value} ${language.t("zone.limits.cpuUnit")}`)}
                onChange={(value) => {
                  setCpu(value || undefined)
                  setError(undefined)
                }}
              />
              <ZoneStepSlider
                dataAction="zone-create-pids"
                label={language.t("zone.limits.pids")}
                hint={language.t("zone.limits.pidsHint")}
                steps={ZONE_PIDS_STEPS}
                value={pids() ?? 0}
                disabled={busy()}
                onChange={(value) => {
                  setPids(value || undefined)
                  setError(undefined)
                }}
              />
              <label class="flex min-w-0 flex-col gap-1.5">
                <span class="text-11-regular text-v2-text-text-muted">{language.t("workspace.zone.create.proxy")}</span>
                <TextInput
                  data-action="zone-create-proxy"
                  type="text"
                  appearance="base"
                  value={proxy()}
                  placeholder={language.t("zone.proxy.placeholder")}
                  disabled={busy()}
                  aria-label={language.t("zone.proxy.label")}
                  onInput={(event) => {
                    setProxy(event.currentTarget.value)
                    setError(undefined)
                  }}
                />
              </label>
            </div>
          </div>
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
          <Button type="submit" variant="contrast" disabled={busy() || !name().trim()}>
            {language.t("workspace.zone.create.button")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
