import { expect, test } from "bun:test"
import { Session } from "@zonecode/schema/session"
import {
  createNewSessionStartState,
  transitionNewSessionStart,
  viewNewSessionStart,
  type NewSessionStartEffect,
  type NewSessionStartEvent,
  type NewSessionStartState,
  type NewSessionWorkspace,
} from "./machine"

const sessionID = Session.ID.make("ses_0123456789abcdefghijklmnop")

const main: NewSessionWorkspace = { type: "existing", directory: "/repo" }

function start(workspace: NewSessionWorkspace) {
  return { type: "start", sessionID, workspace } satisfies NewSessionStartEvent
}

type Replay = {
  state: NewSessionStartState
  steps: { state: NewSessionStartState["type"]; effects: string[] }[]
  effects: NewSessionStartEffect[]
}

// Folds events through the machine and records each step's state and effect types.
function replay(events: NewSessionStartEvent[], from = createNewSessionStartState()) {
  const initial: Replay = { state: from, steps: [], effects: [] }

  return events.reduce((acc, event) => {
    const result = transitionNewSessionStart(acc.state, event)

    return {
      state: result.state,
      steps: [...acc.steps, { state: result.state.type, effects: result.effects.map((effect) => effect.type) }],
      effects: [...acc.effects, ...result.effects],
    }
  }, initial)
}

test("a failed session create on an existing checkout rolls back to the draft instead of promoting", () => {
  const result = replay([start(main), { type: "session.failed", attempt: 1, message: "Session creation failed" }])

  expect(result.steps).toEqual([
    { state: "session", effects: ["session.create"] },
    { state: "idle", effects: ["toast", "tab.rollback"] },
  ])
  expect(result.effects.slice(1)).toEqual([
    { type: "toast", attempt: 1, title: "prompt.toast.sessionCreateFailed.title", message: "Session creation failed" },
    { type: "tab.rollback", attempt: 1 },
  ])

  // The retry is a new attempt, and only a created Session is promoted.
  expect(replay([start(main), { type: "session.created", attempt: 2 }], result.state).steps).toEqual([
    { state: "session", effects: ["session.create"] },
    { state: "started", effects: ["session.promote"] },
  ])
})

test("starts a Session in an existing checkout", () => {
  const result = replay([start(main), { type: "session.created", attempt: 1 }])

  expect(result.steps).toEqual([
    { state: "session", effects: ["session.create"] },
    { state: "started", effects: ["session.promote"] },
  ])
})

// Before, no phase had a time limit: a create whose response stalled left the pending tab on "Starting session" with
// the prompt locked, for good.
test("a stalled session creation times out and rolls back to the draft", () => {
  const last = replay([{ type: "timed-out", attempt: 1, phase: "session" }], replay([start(main)]).state)

  expect(last.state).toEqual({ type: "idle", attempt: 1 })
  expect(last.effects).toEqual([
    { type: "toast.timed-out", attempt: 1, title: "prompt.toast.sessionCreateFailed.title" },
    { type: "tab.rollback", attempt: 1 },
  ])
  // The draft can send again, as a new attempt.
  expect(replay([start(main)], last.state).state).toMatchObject({ type: "session", attempt: 2 })
})

test("ignores results from an earlier attempt", () => {
  const state = replay([start(main), { type: "session.failed", attempt: 1, message: "failed" }, start(main)]).state

  expect(state).toMatchObject({ type: "session", attempt: 2 })

  const stale: NewSessionStartEvent[] = [
    { type: "session.created", attempt: 1 },
    { type: "session.failed", attempt: 1, message: "late" },
  ]

  stale.forEach((event) => {
    const result = transitionNewSessionStart(state, event)
    expect(result.state).toBe(state)
    expect(result.effects).toEqual([])
  })
})

test("accepts a start only while the draft is idle", () => {
  const states = [
    replay([start(main)]).state,
    replay([start(main), { type: "session.created", attempt: 1 }]).state,
    replay([{ type: "dispose" }]).state,
  ]

  states.forEach((state) => {
    const result = transitionNewSessionStart(state, start(main))
    expect(result.state).toBe(state)
    expect(result.effects).toEqual([])
  })
})

test("disposing aborts only an active attempt and ends the machine", () => {
  expect(replay([start(main), { type: "dispose" }]).effects.at(-1)).toEqual({ type: "attempt.abort", attempt: 1 })
  expect(replay([{ type: "dispose" }]).effects).toEqual([])
  expect(replay([start(main), { type: "session.created", attempt: 1 }, { type: "dispose" }]).steps.at(-1)).toEqual({
    state: "disposed",
    effects: [],
  })

  const disposed = replay([start(main), { type: "dispose" }]).state
  const result = transitionNewSessionStart(disposed, { type: "session.created", attempt: 1 })
  expect(result.state).toBe(disposed)
  expect(result.effects).toEqual([])
})

test("the view targets the start's directory", () => {
  expect(
    [
      replay([start(main)]).state,
      replay([start(main), { type: "session.created", attempt: 1 }]).state,
      createNewSessionStartState(),
    ].map(viewNewSessionStart),
  ).toEqual([
    { status: "session.new.starting", directory: "/repo" },
    { status: "session.new.starting", directory: "/repo" },
    { status: "session.new.starting", directory: undefined },
  ])
})
