export * as SessionCompactionBackground from "./compaction-background.js"

import { Effect, Option, Schema } from "effect"
import type { Job } from "../job.js"
import { OutstandingItem } from "../job/recovery.js"
import type { SessionMessage } from "./message.js"
import type { SessionSchema } from "./schema.js"

/** The most running jobs one checkpoint lists. The rest still report back when they finish. */
export const MAX = 20
/** A shell command is cut to this many characters. The list goes into the durable compaction event. */
export const MAX_COMMAND_CHARS = 200

const decode = Schema.decodeUnknownOption(Schema.Array(OutstandingItem))

/**
 * The session's own running background jobs for compaction metadata. Subagents are listed by
 * `SessionCompactionSubagents`, and work running in a subagent belongs to that subagent.
 */
export const collect = (jobs: Pick<Job.Interface, "runningBackground">, sessionID: SessionSchema.ID) =>
  jobs.runningBackground.pipe(
    Effect.map((running) =>
      running
        .flatMap((recovery): OutstandingItem[] => {
          if (recovery.sessionID !== sessionID) return []
          if (recovery.kind === "shell")
            return [
              {
                ...recovery,
                command: recovery.command.length > MAX_COMMAND_CHARS ? `${recovery.command.slice(0, MAX_COMMAND_CHARS - 1)}…` : recovery.command,
              },
            ]
          if (recovery.kind === "video") return [{ kind: "video", sessionID: recovery.sessionID, path: recovery.path }]
          return [recovery]
        })
        .slice(0, MAX),
    ),
  )

/** Explains the `<background-work>` block. The tag holds only the list, so this goes beside it. */
export const NOTE =
  "<background-work> lists this session's background jobs that were running when this checkpoint was written; each sends a <background-result> when it finishes."

/** Renders the `<background-work>` checkpoint block, or an empty string when nothing was running. */
export const format = (message: SessionMessage.CompactionCompleted) => {
  const items = Option.getOrElse(decode(message.metadata?.background), () => [])
  if (items.length === 0) return ""
  return [
    "<background-work>",
    // Every item ran in the compacting session, so no line names its session.
    ...items.map((item) => item.kind === "shell" ? `- shell (${item.shellID}): ${item.command.replace(/\s+/g, " ").trim()}` : item.kind === "image" ? `- image (${item.model}): ${item.path}` : `- video (${item.path})`),
    "</background-work>",
  ].join("\n")
}
