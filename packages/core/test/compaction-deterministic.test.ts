import { describe, expect, test } from "bun:test"
import {
  budgets,
  checkpointContent,
  estimateTokens,
  foldEntries,
  foldQA,
  splitScan,
  DefaultContextLimit,
  type FoldEntry,
} from "@zonecode/core/session/compaction-deterministic"
import { SessionMessage } from "@zonecode/schema/session-message"
import { DateTime } from "effect"

const user = (id: string, text: string): SessionMessage.Info => ({
  id: SessionMessage.ID.make("msg_" + id),
  type: "user",
  text,
  files: [],
  agents: [],
  skills: [],
  time: { created: DateTime.makeUnsafe(0) },
})

const assistant = (id: string, text: string): SessionMessage.Info => ({
  id: SessionMessage.ID.make("msg_" + id),
  type: "assistant",
  agent: "build" as never,
  model: { providerID: "test" as never, id: "model" as never },
  content: [{ type: "text", text }],
  time: { created: DateTime.makeUnsafe(0) },
})

const entry = (id: string, role: FoldEntry["role"], text: string, toolCalls = 0, toolInput = 0, toolResult = 0): FoldEntry => ({
  id,
  role,
  text,
  toolCalls,
  toolInput,
  toolResult,
})

describe("deterministic compaction", () => {
  test("budgets are fractions of the model window (20% tail / 10% fold)", () => {
    expect(budgets(200_000)).toEqual({ tail: 40_000, fold: 20_000 })
    expect(budgets(100_000)).toEqual({ tail: 20_000, fold: 10_000 })
    expect(budgets(0)).toEqual({
      tail: (DefaultContextLimit * 2) / 10,
      fold: DefaultContextLimit / 10,
    })
  })

  test("estimates tokens with CJK weighting", () => {
    expect(estimateTokens("abcdefgh")).toBe(2)
    expect(estimateTokens("你好吗")).toBe(2)
  })

  test("splitScan keeps a user-aligned tail and folds the older prefix", () => {
    const entries = [
      entry("u1", "user", "first question"),
      entry("a1", "assistant", "first answer", 1, 10, 20),
      entry("u2", "user", "second question"),
      entry("a2", "assistant", "second answer"),
    ]
    const all = splitScan(entries, 100_000, 100_000)
    expect(all.tail).toHaveLength(4)
    expect(all.folded).toHaveLength(0)

    const small = splitScan(entries, 5, 100_000)
    expect(small.tail[0]?.role).toBe("user")
    expect(small.folded.length).toBeGreaterThan(0)
    expect(foldQA(small.folded, new Map())).toContain("User: first question")
    expect(foldQA(small.folded, new Map())).toContain("[1 tool calls]")
  })

  test("checkpoint content matches the conversation-checkpoint shape", () => {
    const text = checkpointContent("User: hi\nAssistant: hello")
    expect(text).toContain("<conversation-checkpoint>")
    expect(text).toContain("<summary>")
    expect(text).toContain("</conversation-checkpoint>")
  })

  test("foldEntries folds messages into deterministic Q&A without a model", () => {
    const { entries, snippets } = foldEntries([
      user("u1", "make tests pass"),
      assistant("a1", "working on it"),
      user("u2", "next"),
    ])
    expect(entries.map((e) => e.role)).toEqual(["user", "assistant", "user"])
    expect(snippets.size).toBe(0)
    const qa = foldQA(entries, snippets)
    expect(qa).toBe("User: make tests pass\nAssistant: working on it\nUser: next")
  })
})
