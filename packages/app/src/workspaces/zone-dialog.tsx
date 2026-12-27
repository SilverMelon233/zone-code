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

export type CreatedZone = { readonly name: string; readonly home: string; readonly workspaceID: string }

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
    const ctx = global.serverCtx(ServerConnection.key(props.server))
    if (!ctx) {
      setError(language.t("common.requestFailed"))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const zone = await ctx.sdk.api.zone.create({ name: value })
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
