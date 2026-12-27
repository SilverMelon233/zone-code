import { Tooltip } from "@zonecode/ui/tooltip"
import { Icon } from "@zonecode/ui/icon"
import { Show, createSignal, untrack } from "solid-js"
import {
  displayName,
  getProjectAvatarGenerated,
  getProjectAvatarSource,
  getProjectAvatarVariant,
  ProjectAvatar,
} from "@zonecode/ui/project-avatar"
import { Composer } from "@/composer/composer"
import { ComposerDropzone } from "@/composer/dropzone"
import type { ComposerModel } from "@/composer/model"
import {
  PromptProjectAddButton,
  type PromptProject,
  type PromptProjectController,
} from "@/new-session/project/selector"
import type { useNewSessionLocationDialog } from "@/new-session/location/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { useWorkspaceLocation } from "@/workspaces/location"
import { createProviderTip, ProviderTip } from "@/providers/connect/tip"
import { NEW_SESSION_CONTENT_WIDTH } from "@/new-session/layout"
import { useSettings } from "@/settings/model"
import { NewSessionBrickBreaker } from "./brick-breaker"
import { NewSessionPinBoard } from "./pin-board"
import { NewSessionWordmark } from "./wordmark"
import {
  createWordmarkState,
  selectBrickBreaker,
  selectPinBoard,
  transitionWordmark,
  type WordmarkEvent,
} from "./wordmark-machine"

export function NewSessionView(props: {
  composer: ComposerModel
  project: PromptProjectController
  location: ReturnType<typeof useNewSessionLocationDialog>
  directory: () => string
}) {
  const settings = useSettings()

  const [wordmark, setWordmark] = createSignal(createWordmarkState(false))
  const [logo, setLogo] = createSignal<HTMLDivElement>()

  const dispatchWordmark = (event: WordmarkEvent) =>
    untrack(() => {
      const next = transitionWordmark(wordmark(), event)
      setWordmark(next.state)

      if (next.effects.some((effect) => effect.type === "focus.composer")) props.composer.restoreFocus()
    })

  let panel!: HTMLDivElement

  return (
    <div class="@container relative flex flex-col min-h-0 h-full flex-1">
      <div
        ref={panel}
        data-component="new-session"
        data-focus-scope
        class="relative isolate flex-1 min-h-0 overflow-hidden rounded-[10px] bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]"
      >
        <ComposerDropzone
          active={props.composer.state.drag === "active"}
          input={props.composer.model.selection.current()?.capabilities.input}
        />
        <div class="absolute inset-x-0 top-[25.375%] flex justify-center px-6">
          <div class={NEW_SESSION_CONTENT_WIDTH}>
            <NewSessionWordmark
              ref={setLogo}
              state={wordmark}
              onEvent={dispatchWordmark}
              play
              sound={settings.sounds.interfaceEnabled}
            />
            <div class="mt-8 flex flex-col gap-3">
              <div data-slot="new-session-composer" class="flex flex-col gap-1">
                <div class="relative z-10">
                  <Composer model={props.composer} />
                </div>
                <Show when={props.project.selected()}>
                  {(project) => (
                    <NewSessionLocation
                      project={project()}
                      path={props.directory()}
                      onProjects={() => props.location()}
                    />
                  )}
                </Show>
              </div>
              <Show when={props.project.empty()}>
                <PromptProjectAddButton controller={props.project} />
              </Show>
            </div>
          </div>
        </div>
        <Show when={selectPinBoard(wordmark(), logo())}>
          {(board) => (
            <NewSessionPinBoard
              logo={board().logo}
              sound={settings.sounds.interfaceEnabled}
              entrance={board().entrance}
              closing={board().closing}
              ref={(handle) => dispatchWordmark({ type: "board.mounted", board: handle })}
            />
          )}
        </Show>
        <Show when={selectBrickBreaker(wordmark())}>
          {(game) => (
            <NewSessionBrickBreaker
              panel={panel}
              board={game().board}
              ball={game().ball}
              sound={settings.sounds.interfaceEnabled}
              onDone={() => dispatchWordmark({ type: "game.done" })}
            />
          )}
        </Show>
        <NewSessionTips selection={props.composer.model.selection} onDone={props.composer.restoreFocus} />
      </div>
    </div>
  )
}

function NewSessionTips(props: { selection: ComposerModel["model"]["selection"]; onDone: () => void }) {
  const sdk = useWorkspaceLocation()
  const tip = createProviderTip(() => sdk().directory)

  return <ProviderTip tip={tip} selection={props.selection} onDone={props.onDone} />
}

function NewSessionLocation(props: {
  project: PromptProject
  path: string | undefined
  onProjects: () => void
}) {
  const language = useLanguage()

  return (
    <div class="relative flex min-h-9 min-w-0 items-center gap-3 ps-2 pe-1.5 text-[13px] font-[440] leading-[var(--line-height-compact)] tracking-[-0.04px]">
      <div class="flex min-w-0 max-w-full flex-wrap items-center gap-x-0 gap-y-1 py-1.5">
        <div class="flex min-w-0 max-w-full items-center">
          <Tooltip
            placement="top"
            openDelay={800}
            value={<span>{language.t("session.new.project.trigger.tooltip")}</span>}
            class="flex min-w-0"
          >
            <button
              type="button"
              data-action="prompt-project"
              aria-haspopup="dialog"
              aria-description={language.t("session.new.project.trigger.tooltip")}
              class="flex h-7 items-center gap-1.5 rounded-[4px] text-start ps-1.5 pe-2 text-v2-text-text-muted transition-[background-color,color] hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base min-w-0"
              onClick={props.onProjects}
            >
              <ProjectAvatar
                class="shrink-0"
                fallback={displayName(props.project)}
                src={getProjectAvatarSource(props.project.id, props.project.icon)}
                variant={getProjectAvatarVariant(props.project.icon?.color)}
                generated={getProjectAvatarGenerated(props.project)}
              />
              <span class="min-w-0 truncate">{displayName(props.project)}</span>
              <Icon name="chevron-down" class="shrink-0 text-v2-icon-icon-muted" />
            </button>
          </Tooltip>
        </div>
      </div>
      <Show when={props.path}>
        {(directory) => (
          <div class="flex min-w-0 flex-1 justify-end pe-1.5 @max-[560px]:hidden">
            <Tooltip
              placement="top"
              value={directory()}
              class="flex min-w-0 flex-1"
              contentClass="max-w-[calc(100vw-32px)] break-all"
            >
              <span class="flex min-w-0 flex-1 items-center justify-end" dir="ltr">
                <span
                  data-slot="new-session-location-path"
                  class="min-w-0 cursor-text select-text overflow-hidden text-ellipsis whitespace-nowrap text-v2-text-text-faint [text-align:end]"
                >
                  <bdi dir="ltr">{directory()}</bdi>
                </span>
              </span>
            </Tooltip>
          </div>
        )}
      </Show>
    </div>
  )
}
