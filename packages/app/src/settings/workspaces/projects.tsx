import { Show, createEffect, createMemo, on, untrack, type Component, type JSX } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { createStore } from "solid-js/store"
import { Button } from "@zonecode/ui/button"
import { Icon } from "@zonecode/ui/icon"
import { useLanguage } from "@/runtime/i18n/language"
import { useServer } from "@/runtime/server/current"
import { ServerConnection } from "@/runtime/server/registry"
import { displayName } from "@zonecode/ui/project-avatar"
import type { LocalProject } from "@/shell/state/layout"
import { useCreateZone } from "@/workspaces/zone-dialog"
import { addProjects } from "@/home/projects/add"
import { SettingsSearchEmpty } from "../search-empty"
import { SettingsSearchField } from "../search-field"
import { SettingsProjectRow } from "./project-row"
import type { ZoneLimitsInfo } from "@/workspaces/zone-limits"
import { IconButton } from "@zonecode/ui/icon-button"
import { useGlobal } from "@/runtime/server/runtime"
import { createResource } from "solid-js"
import "@/settings/search.css"
import "@/settings/settings.css"
import "./project.css"

export const SettingsProjects: Component<{
  server: ServerConnection.Any
  active: boolean
  onOpenProject: (project: LocalProject) => void
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  // The server provider mounts this page again for a new controller.
  const context = useServer().ctx
  const global = useGlobal()
  const createZone = useCreateZone()

  const [zones] = createResource(
    () => global.serverCtx(ServerConnection.key(props.server)),
    async (ctx) => {
      if (!ctx) return [] as ZoneLimitsInfo[]
      return ctx.sdk.api.zone.list().catch(() => [] as ZoneLimitsInfo[])
    },
    { initialValue: [] as ZoneLimitsInfo[] },
  )
  const zoneByHome = createMemo(() => new Map(zones().map((zone) => [zone.home, zone])))
  const [store, setStore] = createStore({ filter: "", others: false, page: 1 })

  let focus: string | undefined

  const projects = createMemo(() => context.projects.unique())
  const searchable = createMemo(() => projects().length > 7)
  const query = createMemo(() => (searchable() ? store.filter.trim().toLowerCase() : ""))

  const filtered = createMemo(() =>
    projects().filter(
      (project) =>
        !query() || [displayName(project), project.worktree].some((value) => value.toLowerCase().includes(query())),
    ),
  )

  // Every zone is a region: list them all in the main list (the legacy "used on this client" split hid zones).
  const added = createMemo(() => filtered())
  const PAGE_SIZE = 10
  const pageCount = createMemo(() => Math.max(1, Math.ceil(added().length / PAGE_SIZE)))
  const page = createMemo(() => Math.min(Math.max(1, store.page), pageCount()))
  const paged = createMemo(() => added().slice((page() - 1) * PAGE_SIZE, page() * PAGE_SIZE))

  createEffect(() => {
    if (!searchable()) setStore("filter", "")
  })
  createEffect(() => {
    // Return to the first page when the filter changes or the list shrinks under the current page.
    void query()
    if (untrack(() => store.page) > pageCount()) setStore("page", 1)
  })
  createEffect(
    on(
      () => query(),
      () => setStore("page", 1),
      { defer: true },
    ),
  )

  const addProject = () =>
    createZone({
      server: props.server,
      title: language.t("workspace.zone.create.title"),
      onCreated: (zone) => {
        void addProjects(context, [{ zone: zone.name, directory: zone.home }]).then((project) => {
          if (project) props.onOpenProject(project)
        })
      },
    })

  return (
    <>
      <div class="settings-tab-header" classList={{ "settings-tab-header--stacked": searchable() }}>
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.projects.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.projects.description")}</span>
          </div>
          <div class="settings-tab-header-actions">
            <Show when={projects().length > 0}>
              <Button variant="ghost-muted" icon="plus" onClick={addProject}>
                {language.t("home.project.add")}
              </Button>
            </Show>
            {props.headerAction}
          </div>
        </div>
        <Show when={searchable()}>
          <SettingsSearchField
            value={store.filter}
            active={props.active}
            onInput={(value) => setStore("filter", value)}
            placeholder={language.t("settings.projects.search.placeholder")}
          />
        </Show>
      </div>

      <div class="settings-tab-body">
        <Show
          when={filtered().length > 0}
          fallback={
            <Show
              when={!store.filter.trim() && projects().length === 0}
              fallback={
                <Show
                  when={store.filter.trim()}
                  fallback={
                    <div class="py-12 text-center text-v2-text-text-muted text-13-regular">
                      {language.t("settings.projects.empty")}
                    </div>
                  }
                >
                  <div class="settings-tab-search-empty">
                    <SettingsSearchEmpty query={store.filter} />
                  </div>
                </Show>
              }
            >
              <div
                data-component="settings-project-empty-card"
                class="settings-project-empty-card flex flex-col items-center gap-2 py-24 text-center"
              >
                <Icon name="folder" size="large" class="mb-2 text-v2-icon-icon-muted" />
                <div class="text-13-medium text-v2-text-text-base">{language.t("settings.projects.empty.title")}</div>
                <div class="text-13-regular text-v2-text-text-muted">
                  {language.t("settings.projects.empty.description")}
                </div>
                <Button variant="neutral" icon="plus" class="mt-6" onClick={addProject}>
                  {language.t("home.project.add")}
                </Button>
              </div>
            </Show>
          }
        >
          <div class="flex flex-col gap-3">
            <Show when={added().length > 0}>
              <div role="list" class="settings-project-list">
                <Key each={paged()} by="worktree">
                  {(project) => (
                    <SettingsProjectRow
                      project={project()}
                      server={props.server}
                      zone={zoneByHome().get(project().worktree)}
                      onOpen={props.onOpenProject}
                      onMount={(button) => {
                        if (focus !== project().worktree) return
                        focus = undefined
                        requestAnimationFrame(() => button.focus())
                      }}
                    />
                  )}
                </Key>
              </div>
              <Show when={pageCount() > 1}>
                <div data-component="zone-list-pagination" class="flex items-center justify-between gap-2 pt-3">
                  <span class="text-12-regular text-v2-text-text-muted">
                    {language.t("zone.list.page", { page: page(), pages: pageCount(), total: added().length })}
                  </span>
                  <div class="flex items-center gap-1">
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="chevron-left" />}
                      aria-label={language.t("zone.list.previous")}
                      disabled={page() <= 1}
                      onClick={() => setStore("page", Math.max(1, page() - 1))}
                    />
                    <IconButton
                      variant="ghost-muted"
                      size="small"
                      icon={<Icon name="chevron-right" />}
                      aria-label={language.t("zone.list.next")}
                      disabled={page() >= pageCount()}
                      onClick={() => setStore("page", Math.min(pageCount(), page() + 1))}
                    />
                  </div>
                </div>
              </Show>
            </Show>
          </div>
        </Show>
      </div>
    </>
  )
}
