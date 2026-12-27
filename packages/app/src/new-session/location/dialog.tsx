import { Badge } from "@zonecode/ui/badge"
import { Dialog, DialogBody } from "@zonecode/ui/dialog"
import { useDialog } from "@zonecode/ui/context/dialog"
import { Icon } from "@zonecode/ui/icon"
import { MenuScroll } from "@zonecode/ui/menu-scroll"
import {
  displayName,
  getProjectAvatarGenerated,
  getProjectAvatarSource,
  getProjectAvatarVariant,
  ProjectAvatar,
} from "@zonecode/ui/project-avatar"
import { TextInput } from "@zonecode/ui/text-input"
import { Tooltip } from "@zonecode/ui/tooltip"
import { createTypeahead } from "@zonecode/ui/typeahead"
import { sameDirectory } from "@zonecode/util/path"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import type { PromptProject, PromptProjectController, PromptServer } from "@/new-session/project/selector"
import { useLanguage } from "@/runtime/i18n/language"
import "@/shell/commands/dialog.css"
import "@/shell/palette-menu.css"
import "./dialog.css"
import {
  createLocationDialogState,
  locationDialogView,
  projectEntryID,
  transitionLocationDialog,
  type LocationDialogEvent,
  type LocationEntry,
} from "./machine"

/**
 * Opens the new-session location dialog: added projects across ready servers, a separate list of other server projects.
 * Adding a project picks the server when there are several.
 */
export function useNewSessionLocationDialog(input: {
  project: PromptProjectController
  onDone: () => void
}) {
  const dialog = useDialog()

  return () =>
    void dialog.show(
      () => (
        <NewSessionLocationDialog
          project={input.project}
          current={(project) => (input.project.isSelected(project) ? project.worktree : undefined)}
        />
      ),
      input.onDone,
    )
}

function NewSessionLocationDialog(props: {
  project: PromptProjectController
  /** The project's chosen directory, marked with a check. */
  current: (project: PromptProject) => string | undefined
}) {
  const dialog = useDialog()
  const language = useLanguage()

  const [step, setStep] = createSignal(createLocationDialogState())
  const view = createMemo(() => locationDialogView(step()))

  const current = (entry: LocationEntry) => {
    if (entry.type !== "project") return false
    const destination = props.current(entry.project)

    return destination !== undefined && sameDirectory(entry.project.worktree, destination)
  }

  const matches = (...values: (string | undefined)[]) => {
    const query = step().query.trim().toLowerCase()

    return !query || values.some((value) => value?.toLowerCase().includes(query))
  }

  const projects = () => props.project.projects()

  const otherCount = createMemo(() => projects().filter((project) => !project.used).length)

  const projectEntries = createMemo<LocationEntry[]>(() => {
    const others = step().type === "others"
    const query = step().query.trim()

    return [
      ...projects()
        .filter((project) => (others ? !project.used : project.used || !!query))
        // Remote projects also match their server's name, which their tag shows.
        .filter((project) => matches(displayName(project), project.worktree, tagged(project.server)?.name))
        .map((project) => ({ id: projectEntryID(project), type: "project" as const, project })),
      ...(!others
        ? [
            ...(!query && otherCount() ? [{ id: "other", type: "other" as const }] : []),
            { id: "add", type: "add" as const },
          ]
        : []),
    ]
  })

  const firstOther = createMemo(
    () => projectEntries().find((entry) => entry.type === "project" && !entry.project.used)?.id,
  )

  const serverEntries = createMemo<LocationEntry[]>(() =>
    props.project.servers()
      .filter((server) => matches(server.name))
      .map((server) => ({ id: `server:${server.key}`, type: "server" as const, server })),
  )

  const entries = () => {
    const type = step().type

    if (type === "servers") return serverEntries()

    return projectEntries()
  }

  const title = () => {
    const key = view().titleKey

    return key ? language.t(key) : undefined
  }

  const placeholder = () => language.t(view().placeholderKey)

  const choosesServer = () => props.project.servers().length > 1

  // Every step opens on its first row; the user's choice holds while it stays in the results.
  const typeahead = createTypeahead<LocationEntry>({
    items: entries,
    key: (entry) => entry.id,
    onSelect: choose,
  })

  const activeEntry = typeahead.activeItem

  let resultsRef: HTMLDivElement | undefined
  let inputRef: HTMLInputElement | undefined

  createEffect(() => {
    if (!activeEntry()) return

    const frame = requestAnimationFrame(() =>
      resultsRef?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" }),
    )

    onCleanup(() => cancelAnimationFrame(frame))
  })

  function dispatch(event: LocationDialogEvent) {
    const next = transitionLocationDialog(step(), event)
    setStep(next.state)
    next.effects.forEach((effect) => {
      if (effect.type === "focus") {
        typeahead.setActive(effect.active)
        inputRef?.focus()

        return
      }

      if (effect.type === "project.add") {
        dialog.close()
        props.project.add(effect.server)

        return
      }

      if (effect.type === "project.select") {
        props.project.select(effect.project)
      }

      dialog.close()
    })

    return next
  }

  function choose(entry: LocationEntry | undefined) {
    if (!entry) return
    dispatch({ type: "chosen", entry, active: activeEntry()?.id, choosesServer: choosesServer() })
  }

  const back = () => dispatch({ type: "back" })

  const handleKeyDown = (event: KeyboardEvent) => {
    // SAFETY: this handler is only attached to the search TextInput's <input>, so currentTarget is that element.
    const target = event.currentTarget as HTMLInputElement
    const active = activeEntry()

    const next = dispatch({
      type: "key.down",
      key: event.key,
      direction: language.direction(),
      atStart: target.selectionStart === 0 && target.selectionEnd === 0,
      atEnd: target.selectionStart === target.value.length && target.selectionEnd === target.value.length,
      active,
      choosesServer: choosesServer(),
    })

    if (!next.handled) return typeahead.onKeyDown(event)
    event.preventDefault()

    if (next.stop) event.stopPropagation()
  }

  return (
    <Dialog class="command-palette new-session-location" size="large" fit>
      <DialogBody class="command-palette-body">
        <div class="palette-menu-search">
          <TextInput
            ref={inputRef}
            value={step().query}
            autofocus
            autocomplete="off"
            spellcheck={false}
            appearance="large"
            aria-label={placeholder()}
            placeholder={placeholder()}
            leadingIcon={
              <Show when={view().ownsEscape && step().history.length > 0} fallback={<Icon name="magnifying-glass" />}>
                <Tooltip value={language.t("session.new.location.back")} placement="bottom-start">
                  <button
                    type="button"
                    class="new-session-location-search-back"
                    aria-label={language.t("session.new.location.back")}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={back}
                  >
                    <Icon name="arrow-left" />
                  </button>
                </Tooltip>
              </Show>
            }
            role="combobox"
            aria-expanded="true"
            data-owns-escape={view().ownsEscape ? "" : undefined}
            aria-controls={typeahead.listID}
            aria-activedescendant={typeahead.activeID()}
            onInput={(event) => dispatch({ type: "query.changed", query: event.currentTarget.value })}
            onKeyDown={handleKeyDown}
          />
        </div>
        <div class="new-session-location-divider" aria-hidden="true" />
        <MenuScroll
          class="min-h-0 flex-1"
          viewportClass="command-palette-scroll"
          viewportRef={(el) => (resultsRef = el)}
        >
          <div id={typeahead.listID} class="command-palette-results" role="listbox">
            <div
              class="command-palette-group"
              role={title() ? "group" : undefined}
              aria-labelledby={title() ? `${typeahead.listID}-title` : undefined}
            >
              <Show when={title()}>
                {(value) => (
                  <div id={`${typeahead.listID}-title`} class="command-palette-group-title">
                    {value()}
                  </div>
                )}
              </Show>
              <Show
                when={entries().length > 0}
                fallback={
                  <div class="command-palette-state">{language.t("palette.empty")}</div>
                }
              >
                <For each={entries()}>
                  {(entry, index) => (
                    <>
                      <Show when={view().otherGroupHeader && entry.id === firstOther()}>
                        <div class="command-palette-group-title">
                          {language.t("session.new.location.otherProjects")}
                        </div>
                      </Show>
                      <Show
                        when={
                          index() > 0 &&
                          entry.type === "add"
                        }
                      >
                        <div class="new-session-location-action-divider" role="separator" />
                      </Show>
                      <button
                        type="button"
                        id={typeahead.optionID(entry)}
                        class="command-palette-row palette-menu-row"
                        data-size="compact"
                        classList={{
                          "new-session-location-option": entry.type === "other" || entry.type === "add",
                        }}
                        role="option"
                        aria-selected={activeEntry()?.id === entry.id}
                        data-active={activeEntry()?.id === entry.id ? "" : undefined}
                        onMouseMove={(event) => {
                          // Ignore hover from a static cursor when keyboard scrolling moves rows underneath it.
                          if (event.movementX === 0 && event.movementY === 0) return
                          typeahead.setActive(entry.id)
                        }}
                        // The search field keeps focus and names the active row, so rows are not Tab stops.
                        tabIndex={-1}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(entry)}
                      >
                        <Switch>
                          <Match when={entry.type === "project" && entry}>
                            {(item) => (
                              <ProjectRow project={item().project} path={item().project.worktree} />
                            )}
                          </Match>
                          <Match when={entry.type === "other"}>
                            <div class="command-palette-row-main new-session-location-other">
                              <Icon name="menu" class="command-palette-row-icon" />
                              <span class="command-palette-title palette-menu-title">
                                {language.t("session.new.location.otherProjects")}
                              </span>
                              <span class="new-session-location-count">{otherCount()}</span>
                            </div>
                          </Match>
                          <Match when={entry.type === "add"}>
                            <div class="command-palette-row-main">
                              <Icon name="plus" class="command-palette-row-icon" />
                              <div class="command-palette-row-text">
                                <span class="command-palette-title palette-menu-title">
                                  {language.t("session.new.project.add")}
                                </span>
                              </div>
                            </div>
                          </Match>
                          <Match when={entry.type === "server" && entry}>
                            {(item) => (
                              <div class="command-palette-row-main">
                                <Icon name={serverIcon(item().server)} class="command-palette-row-icon" />
                                <div class="command-palette-row-text">
                                  <span class="command-palette-title palette-menu-title">{item().server.name}</span>
                                  <Show when={item().server.hint}>
                                    {(hint) => <span class="command-palette-description">{hint()}</span>}
                                  </Show>
                                </div>
                              </div>
                            )}
                          </Match>
                        </Switch>
                        <Show when={entry.type === "project" && current(entry)}>
                          <Icon name="check" class="ms-auto shrink-0 text-v2-icon-icon-muted" />
                        </Show>
                      </button>
                    </>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </MenuScroll>
      </DialogBody>
    </Dialog>
  )
}

function ProjectRow(props: { project: PromptProject; path: string }) {
  return (
    <>
      <div class="command-palette-row-main">
        <ProjectAvatar
          class="shrink-0"
          fallback={displayName(props.project)}
          src={getProjectAvatarSource(props.project.id, props.project.icon)}
          variant={getProjectAvatarVariant(props.project.icon?.color)}
          generated={getProjectAvatarGenerated(props.project)}
        />
        <div class="command-palette-row-text">
          <span class="new-session-location-name">
            <span class="command-palette-title palette-menu-title">{displayName(props.project)}</span>
            <ServerTag server={props.project.server} />
          </span>
          <span class="command-palette-description" dir="ltr">
            {props.path}
          </span>
        </div>
      </div>
    </>
  )
}

/** The server a project lives on; projects on the current server have none. */
function ServerTag(props: { server?: PromptServer }) {
  return (
    <Show when={tagged(props.server)}>
      {(server) => (
        <Badge class="new-session-location-tag" variant="subtle" title={server().label}>
          <Icon name={serverIcon(server())} />
          <span>{server().name}</span>
        </Badge>
      )}
    </Show>
  )
}

function tagged(server?: PromptServer) {
  return server?.kind === "current" ? undefined : server
}

function serverIcon(server: PromptServer) {
  if (server.kind === "current") return "monitor"

  return server.kind === "plugin" ? "terminal" : "globe"
}
