import { describe, expect, test } from "bun:test"
import { normalizeBasePath, stripBasePath, withBasePath } from "./base-path"

describe("normalizeBasePath", () => {
  test("is empty at the root", () => {
    expect(normalizeBasePath(undefined)).toBe("")
    expect(normalizeBasePath("/")).toBe("")
    expect(normalizeBasePath("")).toBe("")
  })

  test("has a leading slash and no trailing slash", () => {
    expect(normalizeBasePath("/zonecode/")).toBe("/zonecode")
    expect(normalizeBasePath("opencode")).toBe("/zonecode")
    expect(normalizeBasePath("//a/b//")).toBe("/a/b")
  })
})

describe("withBasePath", () => {
  test("leaves paths alone at the root", () => {
    expect(withBasePath("/new-session?x=1", "")).toBe("/new-session?x=1")
  })

  test("prefixes paths with the base", () => {
    expect(withBasePath("/", "/zonecode")).toBe("/zonecode/")
    expect(withBasePath("/server/a/session/b#m", "/zonecode")).toBe("/zonecode/server/a/session/b#m")
  })
})

describe("stripBasePath", () => {
  test("leaves paths alone at the root", () => {
    expect(stripBasePath("/new-session", "")).toBe("/new-session")
  })

  test("removes the base", () => {
    expect(stripBasePath("/zonecode", "/zonecode")).toBe("/")
    expect(stripBasePath("/zonecode/", "/zonecode")).toBe("/")
    expect(stripBasePath("/zonecode?draftId=1", "/zonecode")).toBe("/?draftId=1")
    expect(stripBasePath("/zonecode/new-session#top", "/zonecode")).toBe("/new-session#top")
  })

  test("keeps paths outside the base", () => {
    expect(stripBasePath("/zonecode-other/x", "/zonecode")).toBe("/zonecode-other/x")
    expect(stripBasePath("/elsewhere", "/zonecode")).toBe("/elsewhere")
  })

  test("round-trips with withBasePath", () => {
    for (const path of ["/", "/new-session", "/server/a/session/b?q=1#h"])
      expect(stripBasePath(withBasePath(path, "/zonecode"), "/zonecode")).toBe(path)
  })
})
