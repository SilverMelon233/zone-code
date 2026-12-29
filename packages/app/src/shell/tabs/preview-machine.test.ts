import { expect, test } from "bun:test"
import { ServerKey } from "@/runtime/server/persistence"
import type { SessionTab } from "./tabs"
import {
  currentPreview,
  INITIAL_PREVIEW_STATE,
  matchesPreview,
  transitionPreview,
  type PreviewEvent,
} from "./preview-machine"

const first: SessionTab = { type: "session", server: ServerKey.make("server"), sessionId: "ses_first" }

const second: SessionTab = { ...first, sessionId: "ses_second" }

test("replacing a preview then keeping the submitted session leaves the replacement active", () => {
  const opened = transitionPreview(INITIAL_PREVIEW_STATE, { type: "open", tab: first })

  const replaced = transitionPreview(opened, { type: "open", tab: second })

  expect(currentPreview(opened)).toBe(first)
  expect(currentPreview(replaced)).toBe(second)
  expect(transitionPreview(replaced, { type: "keep", tab: first })).toBe(replaced)
  expect(transitionPreview(replaced, { type: "keep", tab: second })).toBe(INITIAL_PREVIEW_STATE)
})

test("activation matches both server and session", () => {
  const opened = transitionPreview(INITIAL_PREVIEW_STATE, { type: "open", tab: first })

  expect(matchesPreview(opened, first)).toBe(true)
  expect(transitionPreview(opened, { type: "activate", tab: first })).toBe(opened)

  const unrelated: SessionTab[] = [
    second,
    { ...first, server: ServerKey.make("other") },
    { ...first, sessionId: "ses_child" },
  ]

  for (const tab of unrelated) {
    expect(matchesPreview(opened, tab)).toBe(false)
    expect(transitionPreview(opened, { type: "activate", tab })).toBe(INITIAL_PREVIEW_STATE)
    expect(transitionPreview(opened, { type: "keep", tab })).toBe(opened)
  }

  expect(
    transitionPreview(opened, {
      type: "activate",
      tab: { type: "draft", server: first.server, draftID: "draft", zone: "project", directory: "/project" },
    }),
  ).toBe(INITIAL_PREVIEW_STATE)
})

test("release returns to the reusable idle state and inapplicable events preserve its identity", () => {
  const opened = transitionPreview(INITIAL_PREVIEW_STATE, { type: "open", tab: first })

  const idle = transitionPreview(opened, { type: "release" })

  const events: PreviewEvent[] = [
    { type: "release" },
    { type: "activate", tab: first },
    { type: "keep", tab: first },
  ]

  expect(idle).toBe(INITIAL_PREVIEW_STATE)
  expect(currentPreview(idle)).toBeUndefined()
  expect(matchesPreview(idle, first)).toBe(false)

  for (const event of events) expect(transitionPreview(idle, event)).toBe(idle)
  expect(currentPreview(transitionPreview(idle, { type: "open", tab: second }))).toBe(second)
})
