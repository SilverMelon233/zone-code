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

// The turn's background work: live shells outside its blocking calls.
type Task = { id: string; type: "shell"; label: string; started: number }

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
    const assistant = facts().reduce<SessionMessageAssistant | undefined>((latest, read) => {
      const fact = read()

      if (!fact) return latest

      return fact.open ? fact.message : latest
    }, undefined)

    return {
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

  // Background work: the session's live shells outside its blocking calls.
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

    return shells
  })

  return { blocking, tasks }
}

// One message's part in the history: whether the message is still open. Later parts of a message
// come later in each list, as later messages do in the transcript.
function messageFacts(message: SessionMessageInfo) {
  if (message.type !== "assistant") return

  return {
    message,
    open: message.time.completed === undefined,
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
