import { describe, expect, test } from "bun:test"
import type { FormInfo, PermissionRequest, SessionInfo } from "@zonecode/client/promise"
import { sessionPermissionRequest, sessionFormRequest, sessionTreeIDs } from "@/session/requests/session-request-tree"

// SAFETY: the request lookup reads only a session's id.
const session = (input: { id: string }) => ({ id: input.id }) as SessionInfo

// SAFETY: the request lookup reads only a permission's id and sessionID.
const permission = (id: string, sessionID: string) => ({ id, sessionID }) as PermissionRequest

// SAFETY: the request lookup reads only a form's id, sessionID, and metadata kind.
const question = (id: string, sessionID: string) =>
  ({
    id,
    sessionID,
    title: "Questions",
    metadata: { kind: "question" },
    fields: [{ key: "q0", type: "string" }],
  }) as FormInfo

describe("sessionTreeIDs", () => {
  test("returns only the current session", () => {
    const sessions = [session({ id: "root" }), session({ id: "other" })]
    expect(sessionTreeIDs(sessions, "root")).toEqual(["root"])
    expect(sessionTreeIDs(sessions)).toEqual([])
  })
})

const search = (id: string, sessionID: string) => ({
  ...question(id, sessionID),
  metadata: { kind: "websearch.provider" },
})

describe("sessionPermissionRequest", () => {
  test("finds the current session's permission and ignores other sessions", () => {
    const requests = { root: [permission("perm-root", "root")], other: [permission("perm-other", "other")] }
    expect(sessionPermissionRequest([session({ id: "root" })], requests, "root")?.id).toBe("perm-root")
    expect(sessionPermissionRequest([session({ id: "root" })], requests, "root", (item) => item.id !== "perm-root")).toBe(
      undefined,
    )
    expect(sessionPermissionRequest([session({ id: "root" })], requests, "missing")).toBe(undefined)
  })
})

describe("sessionFormRequest", () => {
  test.each([
    ["prefers the current session question", { root: [question("q-root", "root")] }, "q-root"],
    ["skips unsupported forms", { root: [{ ...question("form", "root"), metadata: { kind: "integration" } }] }, undefined],
    ["finds web search consent", { root: [search("search", "root")] }, "search"],
    ["keeps web search ahead of a later question", { root: [search("search", "root"), question("q", "root")] }, "search"],
    ["keeps a question ahead of a later web search", { root: [question("q", "root"), search("search", "root")] }, "q"],
  ])("%s", (_name, forms, id) => {
    expect(sessionFormRequest([session({ id: "root" })], forms, "root")?.id).toBe(id)
  })
})
