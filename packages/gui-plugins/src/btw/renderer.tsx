import { createMemo, lazy, onCleanup, Show, Suspense } from "solid-js"
import { Icon } from "@zonecode/ui/icon"
import { Command, ComposerPill, createKeyed, Style, usePanel, type PanelTab, type Plugin } from "@zonecode/plugin/gui"
import { Button } from "@zonecode/ui/button"
import styles from "./btw.css?inline"
import { BuiltinPanel, onIdle } from "@zonecode/plugin/gui/builtin"
import type Btw from "./index"
import type { BtwTabView } from "./machine"
import { createBtw } from "./model"

const setup: Plugin.Setup<typeof Btw> = (ctx) => {
  const SessionBtwPanel = lazy(() => import("./panel"))
  onCleanup(onIdle(() => void SessionBtwPanel.preload()))
  const sessions = ctx.sessions
  const btw = createBtw(ctx)
  // Changes when a session mounts or unmounts, not on every switch between sessions.
  const mounted = createMemo(() => !!sessions.current())

  // Tab objects per session, reused so strip updates and session switches do not rebuild a trigger.
  const tabs = new Map<string, Map<string, PanelTab>>()
  const title = (view: BtwTabView) => (view.status === "ready" ? view.question : ctx.t("tab.title"))

  // Drops the tab objects and chats of sessions whose shell tab closed.
  createKeyed(
    () => [...sessions.list().map((session) => session.key), sessions.current()?.key].join("\u0000"),
    () => {
      const keep = new Set(
        [...sessions.list().map((session) => session.key), sessions.current()?.key].filter(
          (key): key is string => key !== undefined,
        ),
      )

      tabs.forEach((_cache, key) => {
        if (!keep.has(key)) tabs.delete(key)
      })
      btw.prune(keep)
    },
  )

  ctx.add(Style, styles)

  ctx.add(ComposerPill, {
    id: "btw",
    order: 10,
    show: (input) => {
      const current = btw.latest(input.session)

      if (!current) return

      const view = current.view
      const running = view.phase === "running"
      const failed = view.phase === "failed"

      return {
        label: ctx.t(running ? "pill.running" : failed ? "pill.failed" : "pill.done"),
        icon: "comment",
        tone: running ? undefined : failed ? "danger" : "success",
        title: view.phase === "loading" || view.phase === "missing" ? undefined : view.question,
      }
    },
    menu: (input) => {
      const current = () => btw.latest(input.session)
      const view = () => current()?.view

      return (
        <div data-component="btw-panel">
          <Show when={view()} keyed>
            {(value) => (
              <>
                <p dir="auto" data-slot="btw-question" data-scrollable>
                  {value.phase === "loading" || value.phase === "missing" ? "" : value.question}
                </p>
                <div data-slot="btw-status" data-status={value.phase}>
                  {ctx.t(
                    value.phase === "running" ? "pill.running" : value.phase === "failed" ? "pill.failed" : "pill.done",
                  )}
                </div>
                {value.phase === "answered" && (
                  <p dir="auto" data-slot="btw-answer" data-scrollable>
                    {value.answer}
                  </p>
                )}
                <div class="flex flex-wrap gap-2 pt-1">
                  <Button
                    data-action="btw-view"
                    size="small"
                    onClick={() => {
                      const id = current()?.id

                      if (!id) return
                      input.close()
                      ctx.layout.open(`${ctx.id}:${id}`, input.session)
                    }}
                  >
                    {ctx.t("pill.view")}
                  </Button>
                  <Button
                    data-action="btw-clear"
                    size="small"
                    variant="danger"
                    onClick={() => {
                      const id = current()?.id

                      if (id) btw.clear(input.session, id)
                      input.close()
                    }}
                  >
                    {ctx.t("pill.clear")}
                  </Button>
                </div>
              </>
            )}
          </Show>
        </div>
      )
    },
  })

  ctx.add(
    Command,
    (): Command => ({
      id: "ask",
      title: ctx.t("command.title"),
      description: ctx.t("command.description"),
      group: ctx.t("command.category.session"),
      slash: { name: "btw", arguments: true },
      hidden: true,
      // Offered while a session is open; the composer's mode picker runs it on every screen width.
      enabled: mounted(),
      run: (input) => btw.ask(input),
    }),
  )

  ctx.add(BuiltinPanel, {
    id: "main",
    region: "side",
    transient: true,
    mobile: {
      get title() {
        return ctx.t("tab.title")
      },
      order: 50,
      kind: "menu",
      icon: "comment",
    },
    // Layouts saved before plugins store the tab as "btw"; as a panel key it leaves like any unlisted transient tab.
    legacy: { btw: "main" },
    // One tab per question. A restored tab stays listed but hidden until the session's store loads so restore keeps
    // it; afterwards a tab without a stored question leaves the strip. A question asked here shows at once.
    list: (input) => {
      if (input.open.length === 0) return []

      const session = input.session
      const cache = tabs.get(session.key) ?? new Map<string, PanelTab>()
      tabs.set(session.key, cache)

      return input.open.flatMap((id) => {
        if (btw.tab(session, id).status === "missing") return []

        const existing = cache.get(id)

        if (existing) return [existing]

        const tab: PanelTab = {
          id,
          get title() {
            return title(btw.tab(session, id))
          },
          get hidden() {
            return btw.tab(session, id).status === "loading"
          },
          label: (state) => (
            <div class="flex min-w-0 items-center gap-1.5">
              <Icon name="comment" class="shrink-0" />
              <span class="truncate">{title(btw.tab(state.session, id))}</span>
              <Show when={btw.unread(state.session, id)}>
                <span
                  role="img"
                  aria-label={ctx.t("tab.unread")}
                  class="size-1.5 shrink-0 rounded-full bg-v2-state-fg-info"
                />
              </Show>
            </div>
          ),
        }

        cache.set(id, tab)

        return [tab]
      })
    },
    render: (props) => {
      const panel = usePanel()
      const id = () => (panel.placement() === "mobile" ? btw.latest(props.session)?.id : props.tab.id)
      createKeyed(
        () => panel.visible() && id(),
        (current) => {
          if (typeof current === "string") btw.seen(props.session, current)
        },
      )

      return (
        <Suspense>
          <Show when={id()} keyed>
            {(current) => <SessionBtwPanel btw={btw} session={props.session} id={current} />}
          </Show>
        </Suspense>
      )
    },
    close: (input) => {
      btw.remove(input.session, input.tab.id)
      tabs.get(input.session.key)?.delete(input.tab.id)
    },
  })
}

export default setup
