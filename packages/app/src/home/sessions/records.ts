import type { SessionInfo } from "@zonecode/client/promise"
import type { LocalProject } from "@/shell/state/layout"
import { displayName } from "@zonecode/ui/project-avatar"
import { compareSessionTime } from "@/shell/layout/helpers"
import { pathKey } from "@/workspaces/path-key"
import { getFilename } from "@zonecode/util/path"

export type HomeSessionRecord = {
  session: SessionInfo
  project: LocalProject
  zoneName: string
}

export function homeSessionLocation(directory: string, branch?: string) {
  return { worktree: getFilename(directory) || directory, branch }
}

export function buildHomeSessionRecords(input: {
  sessions: () => SessionInfo[]
  projectDirectories: () => string[] | undefined
  projects: () => LocalProject[]
  resolveProject?: (session: SessionInfo) => LocalProject | undefined
}) {
  const selected = input.projectDirectories()
  const directories = selected ? new Set(selected.map(pathKey)) : undefined

  const sessions = directories
    ? input.sessions().filter((session) => directories.has(pathKey(session.zone.directory)))
    : input.sessions()

  return [...new Map(sessions.map((session) => [session.id, session] as const)).values()]
    .sort(compareSessionTime)
    .map((session) => {
      const project = input.resolveProject?.(session) ??
        homeProjectForSession(session, input.projects()) ?? {
          id: session.zone.zone,
          worktree: session.zone.directory,
        }

      return { session, project, zoneName: displayName(project) }
    })
}

// Worktree inventories load on demand, so a worktree session may not match any directory yet;
// the session's project ID still identifies its added project.
export function homeProjectForSession<T extends { id?: string; zone?: string; worktree: string; sandboxes?: readonly string[] }>(
  session: SessionInfo,
  projects: readonly T[],
) {
  const directory = pathKey(session.zone.directory)

  const byDirectory = projects
    .filter(
      (item) =>
        pathKey(item.worktree) === directory ||
        directory.startsWith(pathKey(item.worktree).replace(/\/$/, "") + "/") ||
        item.sandboxes?.some((sandbox) => pathKey(sandbox) === directory),
    )
    .sort((a, b) => b.worktree.length - a.worktree.length)[0]

  return (
    byDirectory ??
    projects.find(
      (item) =>
        item.zone === session.zone.zone || item.id === session.zone.zone || item.id === `zone:${session.zone.zone}`,
    )
  )
}
