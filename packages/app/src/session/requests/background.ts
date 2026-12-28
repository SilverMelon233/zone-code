import type {
  JobInfo,
  JsonValue,
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageInfo,
  ShellInfo,
} from "@zonecode/client/promise"
import { Option, Schema } from "effect"
import { createMemo, mapArray } from "solid-js"

// `started` is when the work began running: the latest call's run time, the child session's creation, or the shell's
// start.
type Subagent = {
  id: string
  type: "subagent"
  sessionID: string
  label: string
  agent?: string
  started: number
  // Running jobs in its tree, which its Stop cancels.
  jobs?: string[]
}

type Task = Subagent | { id: string; type: "shell"; label: string; started: number }

// The turn's foreground work.
export type BlockingTask = {
  partID: string
  id?: string
  label?: string
  agent?: undefined
  started: number
  type: "shell"
}

const decodeString = Schema.decodeUnknownOption(Schema.String)

// Tool input and metadata are open JSON, so a field of the wrong type reads as absent.
const text = (value: JsonValue | undefined) => Option.getOrUndefined(decodeString(value))

export function createSessionBackground(input: {
  sessionID: () => string | undefined
  messages: (id: string) => SessionMessageInfo[]
  sessions: () => SessionInfo[]
  status: (id: string) => "idle" | "running"
  shells: () => ShellInfo[]
  // Running background jobs in the session's tree.
  jobs?: () => readonly JobInfo[]
}) {
  // What each message adds to the history below. A message is read again only when it changes, so a history page that
  // lands, or a tool that updates, costs that page or that message and not the loaded transcript.
  const facts = mapArray(
    () => {
      const id = input.sessionID()

      return id ? input.messages(id) : []
    },
    (message) => createMemo(() => messageFacts(message)),
  )

  const history = createMemo(() => {
    // The latest call for each child names it; calls never decide whether it still runs.
    const calls = new Map<string, SubagentCall>()
    const assistant = facts().reduce<SessionMessageAssistant | undefined>((latest, read) => {
      const fact = read()

      if (!fact) return latest
      fact.calls.forEach(([sessionID, call]) => calls.set(sessionID, call))

      return fact.open ? fact.message : latest
    }, undefined)

    return {
      calls,
      blocking:
        assistant?.content.flatMap((part): BlockingTask[] => {
          if (part.type !== "tool" || part.state.status !== "running") return []

          if (part.name !== "shell") return []

          return [
            {
              type: "shell",
              partID: part.id,
              id: text(part.state.metadata.shellID),
              label: text(part.state.input.command),
              agent: undefined,
              started: part.time.ran ?? part.time.created,
            },
          ]
        }) ?? [],
    }
  })

  const blocking = createMemo(() => history().blocking)

  // Like the TUI, a subagent runs exactly while its session, or any session below it, is running. Subagents always run
  // in the background, so every running descendant is background work, and so is an idle one whose tree still runs a
  // job. A subagent job belongs to the child it runs.
  const subagents = createMemo(() => {
    const id = input.sessionID()

    if (!id) return []
    const current = history()
    const sessions = input.sessions()
    const parents = new Map(sessions.map((info) => [info.id, info.parentID]))

    const descends = (sessionID: string, ancestor: string) => {
      const seen = new Set<string>()
      let parentID = parents.get(sessionID)

      while (parentID && !seen.has(parentID)) {
        if (parentID === ancestor) return true
        seen.add(parentID)
        parentID = parents.get(parentID)
      }

      return false
    }

    const jobs = (input.jobs?.() ?? []).filter((job) => job.status === "running")

    // The latest call for a child names it; its own session or its tree's jobs decide whether it still runs. The
    // session list is most recently updated first, so its order would move a child each time its info is read again.
    return oldestFirst(
      sessions.filter((info) => descends(info.id, id)),
      (info) => info.time.created,
    ).flatMap((info): Subagent[] => {
      const owned = jobs.filter((job) => {
        const owner = job.kind === "subagent" ? job.childSessionID : job.sessionID

        return owner === info.id || descends(owner, info.id)
      })

      const running = input.status(info.id) === "running"

      if (!running && owned.length === 0) return []

      const latest = current.calls.get(info.id)

      const item: Subagent = {
        id: info.id,
        type: "subagent",
        sessionID: info.id,
        label: latest?.label ?? info.title ?? info.id,
        agent: latest?.agent,
        started: latest?.started ?? info.time.created,
      }

      if (owned.length > 0) item.jobs = owned.map((job) => job.id)

      return [item]
    })
  })

  // Background work: every running subagent, and the session's live shells outside its blocking calls.
  const tasks = createMemo((): Task[] => {
    const id = input.sessionID()

    if (!id) return []
    const current = history()

    const shells = oldestFirst(input.shells(), (shell) => shell.time.started).flatMap((shell) => {
      if (shell.status !== "running" || shell.metadata.sessionID !== id) return []

      if (current.blocking.some((item) => item.id === shell.id || (!!item.label && shell.command === item.label)))
        return []

      return [{ id: shell.id, type: "shell" as const, label: shell.command, started: shell.time.started }]
    })

    return [...subagents(), ...shells]
  })

  return { blocking, tasks }
}

type SubagentCall = { label: string | undefined; agent: string | undefined; started: number }

// One message's part in the history: the subagents it called and whether it is still open. Later parts of a message
// come later in each list, as later messages do in the transcript.
function messageFacts(message: SessionMessageInfo) {
  if (message.type !== "assistant") return

  return {
    message,
    open: message.time.completed === undefined,
    calls: message.content.flatMap((part): [string, SubagentCall][] => {
      if (part.type !== "tool" || part.name !== "subagent" || part.state.status === "streaming") return []
      const sessionID = text(part.state.metadata?.sessionID)

      if (!sessionID) return []

      return [
        [
          sessionID,
          {
            label: text(part.state.input.description),
            agent: text(part.state.input.agent),
            started: part.time.ran ?? part.time.created,
          },
        ],
      ]
    }),
  }
}

// A row keeps its place for as long as it is listed: work is ordered by when it was created, which never changes, and
// then by id, so two rows never trade places.
function oldestFirst<T extends { id: string }>(items: readonly T[], created: (item: T) => number) {
  return items.toSorted((a, b) => created(a) - created(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// Applies the job.updated events that arrived while the list request was in flight on top of its response, which may
// predate them.
export function mergeJobList<T extends Pick<JobInfo, "id"> & { status: string }>(
  listed: readonly T[],
  updates: ReadonlyMap<string, T>,
) {
  const jobs = new Map(listed.map((job) => [job.id, job]))

  updates.forEach((info, id) => (info.status === "running" ? jobs.set(id, info) : jobs.delete(id)))

  return jobs
}
