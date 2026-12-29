import type { SessionInfo, SessionMessageInfo, SessionMessageUser } from "@zonecode/client/promise"
import { createMediaQuery } from "@solid-primitives/media"
import { createMemo } from "solid-js"
import { useZone } from "@/workspaces/zone"
import { useData } from "@/runtime/server/current"
import { same } from "@/runtime/persistence/equality"
import { containsDirectory } from "@zonecode/util/path"
import { selectSessionUserMessages, selectVisibleSessionUserMessages } from "./session-domain"
import { useSessionLayout } from "./session-layout"
import type { ServerCtx } from "@/runtime/server/runtime"

const emptyMessages: SessionMessageInfo[] = []

const emptyUserMessages: SessionMessageUser[] = []

const idle = { type: "idle" as const }

export function useSessionModel() {
  const data = useData()
  const layout = useSessionLayout()
  const location = useZone()
  const isDesktop = createMediaQuery("(min-width: 768px)")
  const sessionID = createMemo(() => layout.params.id)

  const info = createMemo(() => {
    const id = sessionID()

    return id ? data.session.get(id) : undefined
  })

  const status = createMemo(() => {
    const id = sessionID()

    return id && data.session.status(id) === "running" ? { type: "busy" as const } : idle
  })

  const messages = createMemo(() => {
    const id = sessionID()

    return id ? data.session.message.list(id) : emptyMessages
  })

  const userMessages = createMemo(() => selectSessionUserMessages(messages()), emptyUserMessages, { equals: same })
  const revertMessageID = createMemo(() => info()?.revert?.messageID)

  const visibleUserMessages = createMemo(
    () => selectVisibleSessionUserMessages(userMessages(), revertMessageID()),
    emptyUserMessages,
    { equals: same },
  )

  const project = createMemo(() => sessionProject(data, info(), location().directory))

  return {
    shared: { data },
    project,
    isDesktop,
    workspace: {
      directory: createMemo(() => info()?.zone.directory ?? location().directory),
      current: createMemo(() => false),
    },
    identity: {
      params: layout.params,
      sessionID,
      sessionKey: layout.sessionKey,
      workspaceKey: layout.workspaceKey,
    },
    data: {
      info,
      status,
      working: createMemo(() => {
        const id = sessionID()

        return id ? data.session.status(id) === "running" : false
      }),
      revertMessageID,
    },
    history: {
      messages,
      userMessages,
      visibleUserMessages,
      lastUserMessage: createMemo(() => visibleUserMessages().at(-1)),
    },
    layout: {
      tabs: layout.tabs,
      view: layout.view,
      tabKey: layout.tabKey,
      sessionKey: layout.sessionKey,
    },
  }
}

export type SessionModel = ReturnType<typeof useSessionModel>

/**
 * A session's project from raw server metadata: its project id's, else the project whose root contains `directory`.
 * Global sync's enriched project replaces it once listed.
 */
export function sessionProject(data: ServerCtx["data"], info: SessionInfo | undefined, directory: string) {
  const zones = data.zone.list()
  const zone = info?.zone.zone
  const value =
    zones.find((item) => item.name === zone) ?? zones.find((item) => containsDirectory(item.home, directory))

  if (!value) return

  return {
    id: `zone:${value.name}`,
    zone: value.name,
    canonical: value.home,
    worktree: value.home,
    name: value.name,
    sandboxes: [],
    time: { created: 0, updated: 0, active: 0 },
    worktrees: [],
  }
}

/** A zone project runs only in its zone root, so sessions always run in the project root. */
export function sessionInWorkspace(
  _projects: ServerCtx["sync"]["data"]["project"],
  _info: SessionInfo | undefined,
  _fallback: string,
) {
  return false
}
