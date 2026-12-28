import { Button } from "@zonecode/ui/button"
import { Component, createMemo, createSignal, For, Show } from "solid-js"
import { useParams } from "@solidjs/router"
import { useData } from "@/runtime/server/current"
import { useDialog } from "@zonecode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, DialogTitleGroup } from "@zonecode/ui/dialog"
import { useFilteredList } from "@zonecode/ui/hooks"
import { Icon } from "@zonecode/ui/icon"
import { Loader } from "@zonecode/ui/loader"
import { MenuScroll } from "@zonecode/ui/menu-scroll"
import { Select } from "@zonecode/ui/select"
import { TextInput } from "@zonecode/ui/text-input"
import { useLanguage } from "@/runtime/i18n/language"
import { createSessionForkController } from "@/session/fork"
import type { SessionForkTarget } from "@/session/fork-machine"
import { useZone } from "@/workspaces/zone"
import { useForkZones } from "@/session/fork"
import "@/shell/commands/dialog.css"
import "@/shell/palette-menu.css"
import "@/shell/search-list.css"

interface ForkableMessage {
  id: string
  text: string
  time: string
}

interface ForkOption {
  id: string
  text: string
  time?: string
  target: SessionForkTarget
}

// Message IDs start with `msg_`, so the full-session row's key never matches one.
const FULL_SESSION_KEY = "full"

function targetKey(target: SessionForkTarget) {
  return target.type === "full" ? FULL_SESSION_KEY : target.messageID
}

function formatTime(date: Date, locale: string): string {
  return date.toLocaleTimeString(locale, { timeStyle: "short" })
}

export const DialogFork: Component = () => {
  const params = useParams()
  const data = useData()
  const dialog = useDialog()
  const location = useZone()
  const language = useLanguage()

  // A close from inside the dialog targets its own layer, and the controller stops once that layer starts closing.
  const fork = createSessionForkController({
    surface: "dialog",
    closing: () => dialog.closing,
    onClose: () => dialog.close(),
  })

  const sourceZone = () => data.session.get(params.id ?? "")?.zone.zone ?? location().zone
  const zones = useForkZones(sourceZone)
  const [selectedZone, setSelectedZone] = createSignal<string | undefined>(undefined)
  const zone = () => selectedZone() ?? sourceZone()
  const setZone = (next: string) => setSelectedZone(next)

  const messages = createMemo((): ForkableMessage[] => {
    const sessionID = params.id

    if (!sessionID) return []

    const msgs = data.session.message.list(sessionID)
    const result: ForkableMessage[] = []

    for (const message of msgs) {
      if (message.type !== "user" || !message.text) continue

      result.push({
        id: message.id,
        text: message.text.replace(/\n/g, " ").slice(0, 200),
        time: formatTime(new Date(message.time.created), language.intl()),
      })
    }

    return result.reverse()
  })

  const handleSelect = (target: SessionForkTarget) => {
    const sessionID = params.id

    if (sessionID) void fork.fork({ sessionID, target, zone: zone() })
  }

  return (
    <ForkDialog
      messages={messages()}
      zones={zones()}
      zone={zone()}
      onZoneChange={setZone}
      disabled={fork.view().disabled}
      pending={fork.view().pending}
      onSelect={handleSelect}
    />
  )
}

export const DialogForkMessage: Component<{ sessionID: string; messageID: string }> = (props) => {
  const data = useData()
  const dialog = useDialog()
  const location = useZone()
  const language = useLanguage()

  const fork = createSessionForkController({
    surface: "dialog",
    closing: () => dialog.closing,
    onClose: () => dialog.close(),
  })

  const sourceZone = () => data.session.get(props.sessionID)?.zone.zone ?? location().zone
  const zones = useForkZones(sourceZone)
  const [selectedZone, setSelectedZone] = createSignal<string | undefined>(undefined)
  const zone = () => selectedZone() ?? sourceZone()
  const setZone = (next: string) => setSelectedZone(next)
  const disabled = () => fork.view().disabled

  const submit = () => {
    if (disabled()) return
    void fork.fork({
      sessionID: props.sessionID,
      target: { type: "before", messageID: props.messageID },
      zone: zone(),
    })
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("dialog.fork.message.title")}
          description={language.t("dialog.fork.message.description")}
        />
      </DialogHeader>
      <DialogBody class="flex w-full min-w-0 flex-col gap-3 px-4 pt-4 pb-2">
        <div class="fork-dialog-zone-row">
          <span class="fork-dialog-zone-label">{language.t("dialog.fork.zone")}</span>
          <Select
            aria-label={language.t("dialog.fork.zone")}
            options={zones()}
            current={zones().includes(zone()) ? zone() : zones()[0]}
            value={(item) => item}
            label={(item) => item}
            appearance="base"
            placement="bottom-end"
            gutter={6}
            disabled={disabled()}
            onSelect={(item) => item && setZone(item)}
          />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" disabled={disabled()} onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="contrast" disabled={disabled()} onClick={submit}>
          {language.t("dialog.fork.message.submit")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

export function ForkDialog(props: {
  messages: ForkableMessage[]
  zones: string[]
  zone: string
  onZoneChange: (zone: string) => void
  disabled?: boolean
  pending?: SessionForkTarget
  onSelect: (target: SessionForkTarget) => void
}) {
  const language = useLanguage()

  // As in the TUI, "Full session" sits above the prompts, newest first, so a bare Enter forks the whole session.
  const options = createMemo((): ForkOption[] =>
    props.messages.length === 0
      ? []
      : [
          { id: FULL_SESSION_KEY, text: language.t("dialog.fork.full"), target: { type: "full" } },
          ...props.messages.map((message) => ({
            ...message,
            target: { type: "before" as const, messageID: message.id },
          })),
        ],
  )

  const pendingKey = () => (props.pending ? targetKey(props.pending) : undefined)

  const select = (item: ForkOption | undefined) => {
    if (item && !props.disabled) props.onSelect(item.target)
  }

  const list = useFilteredList({
    items: options,
    key: (x) => x.id,
    filterKeys: ["text"],
    onSelect: select,
  })

  let resultsRef: HTMLDivElement | undefined

  const onKeyDown = (event: KeyboardEvent) => {
    // While a fork runs the list holds still; Escape still reaches the dialog and cancels it.
    if (props.disabled) {
      if (event.key === "Enter" || event.key === "ArrowUp" || event.key === "ArrowDown") event.preventDefault()

      return
    }

    // The pointer leaving the rows clears the highlight, so Enter then forks from the first match.
    if (event.key === "Enter" && !event.isComposing && !list.active()) {
      event.preventDefault()
      select(list.flat()[0])

      return
    }

    list.onKeyDown(event)
    const active = list.active()

    if (!active) return
    resultsRef?.querySelector(`[data-option-key="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest" })
  }

  return (
    <Dialog class="command-palette command-palette-compact fork-dialog" size="large" fit>
      <div class="sr-only">
        <DialogTitle>{language.t("command.session.fork")}</DialogTitle>
      </div>
      <DialogBody class="command-palette-body">
        <div class="palette-menu-search" data-slot="search-list-search">
          <TextInput
            type="search"
            appearance="base"
            class="!w-full"
            leadingIcon={<Icon name="magnifying-glass" />}
            value={list.filter()}
            readOnly={props.disabled}
            onInput={(event) => list.onInput(event.currentTarget.value)}
            onKeyDown={onKeyDown}
            placeholder={language.t("common.search.placeholder")}
            spellcheck={false}
            autocorrect="off"
            autocomplete="off"
            autocapitalize="off"
            autofocus
            aria-label={language.t("common.search.placeholder")}
            showClearButton={!props.disabled && !!list.filter()}
            clearIcon="close"
            clearLabel={language.t("common.clear")}
            onClearClick={() => list.clear()}
          />
        </div>
        <div class="fork-dialog-section fork-dialog-zone-row">
          <span class="fork-dialog-zone-label">{language.t("dialog.fork.zone")}</span>
          <Select
            aria-label={language.t("dialog.fork.zone")}
            options={props.zones}
            current={props.zones.includes(props.zone) ? props.zone : props.zones[0]}
            value={(item) => item}
            label={(item) => item}
            appearance="small"
            placement="bottom-end"
            gutter={6}
            disabled={props.disabled}
            onSelect={(item) => item && props.onZoneChange(item)}
          />
        </div>
        <div class="fork-dialog-section">
          <DialogTitleGroup description={language.t("dialog.fork.description")} />
        </div>
        <MenuScroll class="min-h-0 flex-1" viewportClass="search-list-scroll" viewportRef={(el) => (resultsRef = el)}>
          <Show
            when={list.flat().length > 0}
            fallback={
              <div class="search-list-empty">
                {language.t(props.messages.length > 0 ? "dialog.fork.search.empty" : "dialog.fork.empty")}
              </div>
            }
          >
            <div role="listbox" class="search-list-results" data-slot="search-list-results">
              <For each={list.flat()}>
                {(item) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={list.active() === item.id}
                    aria-busy={pendingKey() === item.id || undefined}
                    disabled={props.disabled}
                    data-option-key={item.id}
                    data-active={list.active() === item.id ? "" : undefined}
                    data-slot="search-list-row"
                    class="search-list-row"
                    onMouseMove={() => !props.disabled && list.setActive(item.id)}
                    onMouseLeave={() => !props.disabled && list.setActive("")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => select(item)}
                  >
                    <span class="search-list-row-text">
                      <span class="search-list-title" data-weight="regular" dir="auto">
                        {item.text}
                      </span>
                    </span>
                    <span class="search-list-trailing" dir="auto">
                      <Show when={pendingKey() === item.id} fallback={item.time}>
                        <Loader class="size-3 shrink-0" />
                      </Show>
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </MenuScroll>
      </DialogBody>
    </Dialog>
  )
}
