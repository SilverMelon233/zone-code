import { Popover } from "@kobalte/core/popover"
import { Badge } from "@zonecode/ui/badge"
import { MenuScroll } from "@zonecode/ui/menu-scroll"
import { createOverlayFocus } from "@zonecode/ui/context/overlay-focus"
import { createEffect, createMemo, For, Match, on, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { composerLanePlacement, useComposerLaneAlignment } from "./composer-lane"
import { currentProgressItem, type ProgressState } from "./progress"
import type { Progress } from "@zonecode/schema/progress"
import "./progress-pill.css"

// The session's progress document as one capsule in the composer lane: the current item, opening a popover
// with the objective, goal, items, next steps, blockers, decisions and update time.
export function SessionProgressPill(props: { progress: ProgressState; defaultOpen?: boolean }) {
  const language = useLanguage()
  const alignment = useComposerLaneAlignment()
  const [state, setState] = createStore({ open: props.defaultOpen ?? false })
  const overlayFocus = createOverlayFocus()
  let trigger: HTMLButtonElement | undefined

  const done = createMemo(() => props.progress.items.filter((item) => item.status === "completed").length)
  const current = createMemo(() => currentProgressItem(props.progress))
  const blocked = createMemo(() => props.progress.items.filter((item) => item.status === "blocked").length)
  const label = () => language.plural("session.progress.label", props.progress.items.length, { done: String(done()) })

  return (
    <div data-component="session-progress-pill" class="flex shrink-0">
      <Popover
        open={state.open}
        onOpenChange={(open) => {
          overlayFocus.openChanged(open)
          setState("open", open)
        }}
        placement={composerLanePlacement(alignment())}
        gutter={8}
      >
        <Popover.Trigger
          ref={trigger}
          as="button"
          type="button"
          data-slot="session-progress-pill"
          data-composer-pill
          data-blocked={blocked() > 0 ? "true" : undefined}
          aria-label={label()}
        >
          <Show when={current()}>
            {(item) => (
              <>
                <span data-composer-pill-icon class="flex size-4 shrink-0 items-center justify-center">
                  <ProgressGlyph status={item().status} />
                </span>
                <span dir="auto" class="min-w-0 max-w-[260px] truncate">
                  {item().content}
                </span>
              </>
            )}
          </Show>
          <Show when={!current()}>
            <span data-composer-pill-icon class="flex size-4 shrink-0 items-center justify-center">
              <ProgressGlyph status={props.progress.blockers.length > 0 ? "blocked" : "in_progress"} />
            </span>
            <span dir="auto" class="min-w-0 max-w-[260px] truncate">
              {props.progress.goal || props.progress.objective || language.t("session.progress.untitled")}
            </span>
          </Show>
          <Show when={done() > 0 || props.progress.items.length > 0}>
            <Badge data-slot="session-progress-count" dir="ltr" class="shrink-0">
              {`${done()}/${props.progress.items.length}`}
            </Badge>
          </Show>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            data-slot="session-progress-panel"
            data-composer-pill-panel
            aria-label={label()}
            onCloseAutoFocus={(event) => overlayFocus.restore(event, trigger)}
          >
            <ProgressDetails progress={props.progress} />
          </Popover.Content>
        </Popover.Portal>
      </Popover>
    </div>
  )
}

function ProgressDetails(props: { progress: ProgressState }) {
  const language = useLanguage()
  let list: HTMLDivElement | undefined

  createEffect(
    on(
      () => props.progress.items.findIndex((item) => item.status === "in_progress"),
      (index) => {
        if (index < 0 || !list) return
        list.querySelectorAll('[data-slot="session-progress-row"]')[index]?.scrollIntoView({ block: "nearest" })
      },
    ),
  )

  const updated = () => {
    const value = props.progress.updatedAt
    if (!value) return ""
    try {
      return new Date(value).toLocaleString()
    } catch {
      return new Date(value).toISOString()
    }
  }

  return (
    <MenuScroll data-slot="session-progress-details" class="max-h-[360px]" viewportClass="p-2">
      <div data-slot="session-progress-section">
        <div data-slot="session-progress-heading">{language.t("session.progress.objective")}</div>
        <div data-slot="session-progress-text">{props.progress.objective || "—"}</div>
      </div>
      <div data-slot="session-progress-section">
        <div data-slot="session-progress-heading">{language.t("session.progress.goal")}</div>
        <div data-slot="session-progress-text">{props.progress.goal || "—"}</div>
      </div>
      <div data-slot="session-progress-section">
        <div data-slot="session-progress-heading">{language.t("session.progress.items")}</div>
        <div data-slot="session-progress-list" ref={list}>
          <Show when={props.progress.items.length > 0} fallback={<div data-slot="session-progress-empty">—</div>}>
            <For each={props.progress.items}>
              {(item) => (
                <div data-slot="session-progress-row" data-status={item.status}>
                  <span class="flex h-5 shrink-0 items-center">
                    <ProgressGlyph status={item.status} />
                  </span>
                  <span data-slot="session-progress-text" dir="auto">
                    {item.content}
                    <Show when={item.note}>
                      {(note) => <span data-slot="session-progress-note"> — {note()}</span>}
                    </Show>
                  </span>
                </div>
              )}
            </For>
          </Show>
        </div>
      </div>
      <ProgressList heading={language.t("session.progress.next")} items={props.progress.next} />
      <ProgressList heading={language.t("session.progress.blockers")} items={props.progress.blockers} />
      <ProgressList heading={language.t("session.progress.decisions")} items={props.progress.decisions} />
      <Show when={updated()}>
        <div data-slot="session-progress-updated">{updated()}</div>
      </Show>
    </MenuScroll>
  )
}

function ProgressList(props: { heading: string; items: readonly string[] }) {
  return (
    <Show when={props.items.length > 0}>
      <div data-slot="session-progress-section">
        <div data-slot="session-progress-heading">{props.heading}</div>
        <For each={props.items}>{(item) => <div data-slot="session-progress-bullet">{item}</div>}</For>
      </div>
    </Show>
  )
}

function ProgressGlyph(props: { status: Progress.ItemStatus }) {
  return (
    <svg
      data-slot="session-progress-glyph"
      data-status={props.status}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      aria-hidden="true"
      class="shrink-0"
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" />
      <Switch>
        <Match when={props.status === "in_progress"}>
          <path d="M8 4a4 4 0 0 0 0 8V4Z" fill="currentColor" />
        </Match>
        <Match when={props.status === "completed"}>
          <path d="M5 8 7.5 11 11 5.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" />
        </Match>
        <Match when={props.status === "blocked"}>
          <path d="M8 4.5v4M8 11v.5" stroke="currentColor" stroke-linecap="round" />
        </Match>
        <Match when={props.status === "cancelled"}>
          <path d="M3.5 12.5 12.5 3.5" stroke="currentColor" />
        </Match>
      </Switch>
    </svg>
  )
}
