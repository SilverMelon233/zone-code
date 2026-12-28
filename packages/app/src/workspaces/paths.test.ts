import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@zonecode/client/promise"
import { mergeWorkspaceSessionInventory, sessionsForWorkspace } from "./paths"
import { pathKey } from "./path-key"

test.each([
  ["/tmp/demo///", "/tmp/demo"],
  ["C:\\tmp\\demo\\\\", "C:/tmp/demo"],
  ["/", "/"],
  ["///", "/"],
  ["C:\\", "C:/"],
  ["C://", "C:/"],
  ["C:///", "C:/"],
])("pathKey(%p) is %p", (input, expected) => {
  expect(String(pathKey(input))).toBe(expected)
})

describe("sessionsForWorkspace", () => {
  const session = (id: string, directory: string, updated: number, archived = false): SessionInfo =>
    ({
      id,
      projectID: "p",
      zone: { zone: "test", directory },
      time: { created: updated, updated, ...(archived ? { archived: updated } : {}) },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }) as SessionInfo

  test("keeps running sessions under the workspace, newest first", () => {
    const sessions = [
      session("a", "/repo/sub", 1),
      session("b", "/repo/other", 3),
      session("c", "/repo/sub/file", 2),
      session("d", "/repo/sub", 4, true),
      session("e", "/repo-other", 5),
    ]

    expect(sessionsForWorkspace(sessions, "/repo/sub").map((item) => item.id)).toEqual(["c", "a"])
  })

  test("merges cached sessions by most recently updated", () => {
    const merged = mergeWorkspaceSessionInventory([session("a", "/repo", 1)], [session("a", "/repo", 2), session("b", "/repo", 1)])

    expect(merged.map((item) => item.id)).toEqual(["a", "b"])
    expect(merged[0]?.time.updated).toBe(2)
  })
})
