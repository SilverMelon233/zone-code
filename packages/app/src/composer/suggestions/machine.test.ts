import { expect, test } from "bun:test"
import type { ComposerHistoryEntry, ComposerPersistedState } from "../types"
import {
  composerHistoryPreviewHeight,
  createComposerInteractionState,
  transitionComposer,
  type ComposerInteractionEvent,
  type ComposerInteractionState,
  type ComposerSavedDraft,
} from "./machine"

function persisted(value = "", cursor = value.length): ComposerPersistedState {
  return {
    prompt: [{ type: "text", content: value, start: 0, end: value.length }],
    cursor,
    context: { items: [] },
  }
}

function key(key: string, input: { ctrl?: boolean; ids?: string[]; empty?: boolean } = {}): ComposerInteractionEvent {
  return {
    type: "key.down",
    key,
    ctrl: input.ctrl ?? false,
    composing: false,
    ids: input.ids ?? [],
    empty: input.empty,
  }
}

const shot = { type: "path" as const, id: "shot", filename: "shot.png", mime: "image/png", path: "/tmp/shot.png" }
const other = { type: "path" as const, id: "other", filename: "other.png", mime: "image/png", path: "/tmp/other.png" }
const written: ComposerSavedDraft = { entry: { prompt: [...persisted().prompt, shot], metadata: ["c1"] }, cursor: 0 }
const entries: ComposerHistoryEntry[] = [{ prompt: [...persisted().prompt, other] }, { prompt: persisted("older").prompt }]

function step(direction: "up" | "down", text = "", cursor = 0): ComposerInteractionEvent {
  return { type: "history.step", direction, text, cursor, entries, capture: () => written }
}

function browsing(index: number): ComposerInteractionState {
  return { ...createComposerInteractionState(), popover: { type: "browsing", index, saved: written }, focus: "editor" }
}

function history(height?: number): ComposerInteractionState {
  return {
    ...createComposerInteractionState(),
    popover: { type: "history", query: "", activeID: "history:0", saved: written, height },
    focus: "history-search",
  }
}

test("searching history from a recalled entry still cancels back to the draft the user wrote", () => {
  const recalled = transitionComposer(createComposerInteractionState(), step("up"), persisted())
  expect(recalled.state.popover).toEqual({ type: "browsing", index: 0, saved: written })
  expect(recalled.commands).toEqual([{ type: "history.apply", entry: entries[0], cursor: 0 }])

  const shown: ComposerSavedDraft = { entry: entries[0]!, cursor: 0 }
  const opened = transitionComposer(recalled.state, { type: "history.open", id: "history:0", saved: shown }, persisted())
  expect(opened.handled).toBe(true)
  expect(opened.state.popover).toMatchObject({ type: "history", saved: written })

  const cancelled = transitionComposer(opened.state, key("Escape"), persisted())
  expect(cancelled.state.popover).toEqual({ type: "closed" })
  expect(cancelled.commands).toEqual([{ type: "history.restore", draft: written, focus: true }])
})

test("a pointer outside a history preview or switching to shell restores the draft", () => {
  const dismissed = transitionComposer(history(), { type: "popover.dismiss" }, persisted())
  expect(dismissed.state).toMatchObject({ popover: { type: "closed" }, focus: "external" })
  expect(dismissed.commands).toEqual([{ type: "history.restore", draft: written, focus: false }])

  const shell = transitionComposer(history(), { type: "mode.shell" }, persisted())
  expect(shell.state.popover).toEqual({ type: "closed" })
  expect(shell.commands).toEqual([
    { type: "history.restore", draft: written, focus: false },
    { type: "draft.setMode", mode: "shell" },
  ])
})

test("mode changes switch between normal, shell, btw and goal", () => {
  const from = createComposerInteractionState()
  expect(transitionComposer(from, { type: "mode.set", mode: "btw" }, persisted()).commands).toEqual([
    { type: "draft.setMode", mode: "btw" },
  ])
  expect(transitionComposer(from, { type: "mode.set", mode: "goal" }, persisted()).commands).toEqual([
    { type: "draft.setMode", mode: "goal" },
  ])
  const shell = { ...persisted(), mode: "shell" as const }
  expect(transitionComposer(from, { type: "mode.set", mode: "shell" }, shell).commands).toEqual([])
  expect(transitionComposer(from, { type: "mode.normal" }, shell).commands).toEqual([
    { type: "draft.setMode", mode: "normal" },
  ])
})

test("the preview height lives exactly as long as the history list", () => {
  const opened = transitionComposer(
    createComposerInteractionState(),
    { type: "history.open", id: "history:0", saved: written, height: 142 },
    persisted(),
  )
  expect(composerHistoryPreviewHeight(opened.state)).toBe(142)

  const select: ComposerInteractionEvent = {
    type: "popover.select",
    item: { id: "history:1", kind: "history", label: "older", history: entries[1] },
  }

  for (const event of [key("Escape"), key("Tab"), select, { type: "popover.dismiss" }, { type: "history.reset" }] as const)
    expect(composerHistoryPreviewHeight(transitionComposer(history(142), event, persisted()).state)).toBeUndefined()

  expect(transitionComposer(history(142), select, persisted()).commands).toEqual([
    { type: "history.apply", entry: entries[1] },
  ])
})

test("plain arrows browse history within its bounds and back to the written draft", () => {
  const oldest = browsing(1)
  expect(transitionComposer(oldest, step("up"), persisted("older")).state).toBe(oldest)
  const newer = transitionComposer(oldest, step("down", "older", 5), persisted("older"))
  expect(newer.state.popover).toEqual({ type: "browsing", index: 0, saved: written })
  expect(newer.commands).toEqual([{ type: "history.apply", entry: entries[0] }])

  const back = transitionComposer(browsing(0), step("down"), persisted())
  expect(back.state.popover).toEqual({ type: "closed" })
  expect(back.commands).toEqual([{ type: "history.restore", draft: written, focus: true }])
})

test("typing with nothing open keeps the same state and asks for nothing", () => {
  const idle: ComposerInteractionState = { ...createComposerInteractionState(), focus: "editor" }
  const typed = transitionComposer(idle, { type: "input.changed", value: "hello", persist: false }, persisted("hello"))
  expect(typed.state).toBe(idle)
  expect(typed.commands).toEqual([])
})
