import { batch, startTransition } from "solid-js"
import type { SessionInfo } from "@zonecode/client/promise"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import type { Project } from "@/runtime/server/types"
import { pathKey } from "@/workspaces/path-key"
import { tabKey, useTabs, type Tab } from "./tabs"

// A linked worktree can live outside the project's root directory.
export function tabProjectDirectory(ctx: ServerCtx | undefined, tab: Tab, cached?: string, routedID?: string) {
  const session =
    tab.type === "session" ? ctx?.data.session.get(routedID ?? tab.routeSessionId ?? tab.sessionId) : undefined

  const directory = tab.type === "draft" ? tab.directory : (session?.zone.directory ?? cached)

  if (!directory) return

  return (
    (session && ctx?.projects.forSession(session)?.worktree) ||
    ctx?.data.location.info({ zone: session?.zone.zone ?? "", directory })?.project.canonical ||
    ctx?.projects.forDirectory(directory)?.worktree ||
    directory
  )
}

export function createProjectSessionActions() {
  const global = useGlobal()

  const tabs = useTabs()

  return {
    openProjectNewSession(conn: ServerConnection.Any, directory: string, zone?: string) {
      const ctx = global.serverCtx(ServerConnection.key(conn))
      const resolved = zone ?? ctx?.projects.forDirectory(directory)?.zone ?? ""
      ctx?.projects.touch(directory)
      void tabs.newDraft({ server: ServerConnection.key(conn), zone: resolved, directory })
    },
    openProjectSession(
      conn: ServerConnection.Any,
      directory: string,
      session: SessionInfo,
      options?: { preview?: boolean },
    ) {
      const ctx = global.serverCtx(ServerConnection.key(conn))

      if (!ctx) return
      void ctx.data.session.message.sync(session.id).catch(() => undefined)
      void startTransition(() => {
        ctx.data.session.remember(ctx.data.session.get(session.id) ?? session)
        ctx.projects.touch(directory)

        if (options?.preview) {
          tabs.previewSession({ server: ServerConnection.key(conn), sessionId: session.id })

          return
        }

        const tab = tabs.addSessionTab({ server: ServerConnection.key(conn), sessionId: session.id })

        tabs.select(tab)
      })
    },
    // Closes the project's tabs on that server and takes it off this client's projects until it is used again.
    closeProject(server: ServerConnection.Key, project: Pick<Project, "worktree">) {
      const ctx = global.serverCtx(server)

      if (!ctx) return

      const keys = new Set(
        tabs.store.flatMap((tab) =>
          tab.server === server &&
          pathKey(tabProjectDirectory(ctx, tab, tabs.info[tabKey(tab)]?.directory) ?? "") === pathKey(project.worktree)
            ? [tabKey(tab)]
            : [],
        ),
      )

      const keep = tabs.store.find((tab) => !keys.has(tabKey(tab)))

      batch(() => {
        if (keep && keys.size > 0) tabs.closeTabs([...keys], keep)

        if (!keep)
          tabs.store
            .flatMap((tab, index) => (keys.has(tabKey(tab)) ? [index] : []))
            .toReversed()
            .forEach((index) => tabs.closeTab(index))
        ctx.projects.hide(project)
      })
    },
  }
}
