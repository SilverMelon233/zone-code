import type { SessionMessageInfo } from "@zonecode/client/promise"
import { Progress } from "@zonecode/schema/progress"

export type ProgressState = Progress.State

// The server stores one fixed progress document per session; the transcript's newest completed `progress`
// call before the revert boundary is the current state.
export function sessionProgress(messages: readonly SessionMessageInfo[], boundary?: string): ProgressState | undefined {
  const end = boundary ? messages.findIndex((message) => message.id === boundary) : -1
  const input = messages
    .slice(0, end === -1 ? messages.length : end)
    .flatMap((message) => (message.type === "assistant" ? message.content : []))
    .findLast((item) => item.type === "tool" && item.name === "progress" && item.state.status === "completed")
  if (input?.type !== "tool" || input.state.status !== "completed") return undefined
  const stored = Progress.decodeState(input.state.metadata?.progress)
  if (stored._tag === "Some") return stored.value
  const fromInput = Progress.decodeInput(input.state.input)
  return fromInput._tag === "Some"
    ? { version: 1, ...fromInput.value, updatedAt: 0 }
    : undefined
}

/** The item the agent is on: the one in progress, else the first blocked one, else the next pending one. */
export function currentProgressItem(state: ProgressState) {
  return (
    state.items.find((item) => item.status === "in_progress") ??
    state.items.find((item) => item.status === "blocked") ??
    state.items.find((item) => item.status === "pending") ??
    state.items.at(-1)
  )
}

export const progressFinished = (state: ProgressState) =>
  state.items.length > 0 &&
  state.items.every((item) => item.status === "completed" || item.status === "cancelled") &&
  state.blockers.length === 0
