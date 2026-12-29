import type { FormInfo, PermissionRequest, SessionInfo } from "@zonecode/client/promise"
import type { Data } from "@zonecode/client/solid"

function sessionTreeRequest<T>(
  session: SessionInfo[],
  request: Record<string, T[] | undefined> | ((sessionID: string) => T[] | undefined),
  sessionID?: string,
  include: (item: T) => boolean = () => true,
) {
  const ids = sessionTreeIDs(session, sessionID)

  if (!ids.length) return
  const list = (id: string) => (request instanceof Function ? request(id) : request[id])
  const id = ids.find((id) => list(id)?.some(include))

  if (!id) return

  return list(id)?.find(include)
}

export function sessionTreeIDs(_session: SessionInfo[], sessionID?: string) {
  return sessionID ? [sessionID] : []
}

// Only a running Session can hold a pending permission or form, and events keep loaded requests current, so idle
// sessions without a cached request are never read. One that still has cached requests is read too, so a reconnect clears requests answered
// while the client was offline.
export function sessionMayHoldRequests(data: Data, sessionID: string) {
  return (
    data.session.status(sessionID) === "running" ||
    !!data.session.permission.list(sessionID)?.length ||
    !!data.session.form.list(sessionID)?.length
  )
}

export function sessionPermissionRequest(
  session: SessionInfo[],
  request: Record<string, PermissionRequest[] | undefined> | ((sessionID: string) => PermissionRequest[] | undefined),
  sessionID?: string,
  include: (item: PermissionRequest) => boolean = () => true,
  shownID?: string,
) {
  // Keep the request already on screen while it is pending, so a later request in another session of the tree
  // cannot replace it and take the user's answer.
  if (shownID) {
    const list = (id: string) => (request instanceof Function ? request(id) : request[id])

    const shown = sessionTreeIDs(session, sessionID)
      .flatMap((id) => list(id) ?? [])
      .find((item) => item.id === shownID && include(item))

    if (shown) return shown
  }

  return sessionTreeRequest(session, request, sessionID, include)
}

export function sessionFormRequest(
  session: SessionInfo[],
  request: Record<string, FormInfo[] | undefined> | ((sessionID: string) => FormInfo[] | undefined),
  sessionID?: string,
  include: (item: FormInfo) => boolean = (item) =>
    item.metadata?.kind === "question" ||
    item.metadata?.kind === "websearch.provider",
) {
  return sessionTreeRequest(session, request, sessionID, include)
}
