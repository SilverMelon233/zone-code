import { containsDirectory } from "@zonecode/util/path"
import type { SessionInfo } from "@zonecode/client/promise"

type WorkspaceProject = {
  id?: string
  worktree: string
  sandboxes?: readonly string[]
}

export function sessionsForWorkspace(sessions: readonly SessionInfo[], workspace: string) {
  return sessions
    .filter((session) => session.time.archived === undefined)
    .filter((session) => containsDirectory(workspace, session.location.directory))
    .toSorted((a, b) => b.time.updated - a.time.updated)
}

export function mergeWorkspaceSessionInventory(server: readonly SessionInfo[], cached: readonly SessionInfo[]) {
  const sessions = new Map(server.map((session) => [session.id, session]))
  cached.forEach((session) => {
    const current = sessions.get(session.id)

    if (!current || session.time.updated > current.time.updated) sessions.set(session.id, session)
  })

  return [...sessions.values()]
}

export function isProjectDirectory(project: WorkspaceProject | undefined, directory: string) {
  if (!project || project.id === "global") return false

  return [project.worktree, ...(project.sandboxes ?? [])].some((root) => containsDirectory(root, directory))
}
