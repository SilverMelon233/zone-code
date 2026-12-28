import type { ServerCtx } from "@/runtime/server/runtime"

export async function addProjects(context: ServerCtx, zones: Array<{ zone: string; directory: string }>) {
  const projects = await Promise.all(zones.map((item) => context.projects.add(item.zone, item.directory)))

  // Additions finish in any order; the first directory is the one the caller opens.
  if (projects[0]) context.projects.touch(projects[0].worktree)

  return projects[0]
}
