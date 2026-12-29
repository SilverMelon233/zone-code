import type { SessionMessageAssistantTool, SessionMessageInfo } from "@zonecode/client/promise"
import { Option, Schema } from "effect"
import { currentToolInput, currentToolMetadata } from "../message/current-tool-state"
import { toolRule } from "./rules"

export type TimelineEventKind = "shell"

export type TimelineEventVerb = "started" | "ran" | "finished" | "stopped"

export type TimelineEvent = {
  verb: TimelineEventVerb | "updated"
  kind: TimelineEventKind
  failed: boolean
  /** What opening the row lists: a shell's command, and where it leads. */
  title?: string
  shellID?: string
  count?: number
}

/** Status labels shared by shell summaries. */
export const verbKeys = {
  started: "ui.timeline.event.started",
  ran: "ui.timeline.activity.ran",
  finished: "ui.timeline.event.finished",
  stopped: "ui.timeline.event.stopped",
} as const

/** How a group's label counts work that runs on, beside its other calls: "1 command, started 1 shell". */
export const launchKeys = {
  started: "ui.timeline.activity.startedShells",
  ran: "ui.timeline.activity.commands",
  finished: "ui.timeline.activity.finishedShells",
  stopped: "ui.timeline.activity.stoppedShells",
} as const

// Text a call or notice carries, where it is not empty.
const decodeText = Schema.decodeUnknownOption(Schema.NonEmptyString)

/**
 * What a shell call says happened. A call still being written has nothing to count yet.
 */
export function toolEvent(tool: SessionMessageAssistantTool): TimelineEvent | undefined {
  if (toolRule(tool).name !== "shell") return undefined
  const state = tool.state

  if (state.status === "streaming") return undefined
  const input = currentToolInput(tool)
  const metadata = currentToolMetadata(tool)
  const item = {
    kind: "shell" as const,
    title: Option.getOrUndefined(decodeText(input.command)),
    shellID: Option.getOrUndefined(decodeText(metadata.shellID)),
  }

  if (state.status === "running") return { ...item, verb: "started", failed: false }

  const background = metadata.status === "running" || input.background === true

  if (state.status === "error") {
    if (state.error.type === "aborted") return { ...item, verb: "stopped", failed: false }

    return { ...item, verb: background ? "started" : "ran", failed: true }
  }

  return { ...item, verb: background ? "started" : "ran", failed: false }
}

/** The outcome a background shell reports when it finishes. */
export function noticeEvent(message: SessionMessageInfo): TimelineEvent | undefined {
  if (message.type !== "synthetic") return undefined
  const source = message.metadata?.source

  if (source !== "shell") return undefined
  const state = message.metadata?.state

  const item = {
    kind: "shell" as const,
    title: Option.getOrUndefined(decodeText(message.description)),
    shellID: Option.getOrUndefined(decodeText(message.metadata?.shellID)),
  }

  if (state === "cancelled") return { ...item, verb: "stopped", failed: false }

  return { ...item, verb: "finished", failed: state === "error" }
}

/** Which shell an event is about, where it says. */
export function workKey(event: TimelineEvent) {
  return event.shellID ? `shell:${event.shellID}` : undefined
}
