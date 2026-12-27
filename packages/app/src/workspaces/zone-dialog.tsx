import { Button } from "@zonecode/ui/button"
import { useDialog } from "@zonecode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@zonecode/ui/dialog"
import { TextInput } from "@zonecode/ui/text-input"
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
}

const GIB = 1024 * 1024 * 1024

function parseOptionalNumber(value: string | undefined) {
  const raw = (value ?? "").trim()
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN
}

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
  const [memory, setMemory] = createSignal("")
  const [cpu, setCpu] = createSignal("")
  const [pids, setPids] = createSignal("")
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
    const memGiB = parseOptionalNumber(memory())
    const cpuValue = parseOptionalNumber(cpu())
    const pidsValue = parseOptionalNumber(pids())
    if (
      (memGiB !== undefined && Number.isNaN(memGiB)) ||
      (cpuValue !== undefined && Number.isNaN(cpuValue)) ||
      (pidsValue !== undefined && Number.isNaN(pidsValue))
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
      const zone = await ctx.sdk.api.zone.create({
        name: value,
        ...(memGiB === undefined ? {} : { memoryMax: Math.round(memGiB * GIB) }),
        ...(cpuValue === undefined ? {} : { cpuMax: cpuValue }),
        ...(pidsValue === undefined ? {} : { pidsMax: Math.round(pidsValue) }),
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
            <div class="grid grid-cols-3 gap-2">
              <label class="flex min-w-0 flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-muted">{language.t("zone.limits.memory")}</span>
                <TextInput
                  type="number"
                  min="0"
                  step="0.1"
                  value={memory()}
                  placeholder="16"
                  disabled={busy()}
                  onInput={(event) => {
                    setMemory(event.currentTarget.value)
                    setError(undefined)
                  }}
                />
              </label>
              <label class="flex min-w-0 flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-muted">{language.t("zone.limits.cpu")}</span>
                <TextInput
                  type="number"
                  min="0"
                  step="0.1"
                  value={cpu()}
                  placeholder="4"
                  disabled={busy()}
                  onInput={(event) => {
                    setCpu(event.currentTarget.value)
                    setError(undefined)
                  }}
                />
              </label>
              <label class="flex min-w-0 flex-col gap-1">
                <span class="text-11-regular text-v2-text-text-muted">{language.t("zone.limits.pids")}</span>
                <TextInput
                  type="number"
                  min="0"
                  step="1"
                  value={pids()}
                  placeholder="8192"
                  disabled={busy()}
                  onInput={(event) => {
                    setPids(event.currentTarget.value)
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
