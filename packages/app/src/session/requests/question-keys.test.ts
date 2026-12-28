import { describe, expect, test } from "bun:test"
import { questionEnter } from "./question-keys"

const enter = (keys: { shift?: boolean; alt?: boolean; ctrl?: boolean; meta?: boolean } = {}) =>
  questionEnter({
    key: "Enter",
    keyCode: 0,
    repeat: false,
    altKey: keys.alt ?? false,
    shiftKey: keys.shift ?? false,
    isComposing: false,
  })

describe("questionEnter", () => {
  test("Enter submits and Shift+Enter selects", () => {
    expect(enter()).toBe("submit")
    expect(enter({ shift: true })).toBe("select")
  })

  test("Alt+Enter and composition do nothing", () => {
    const key = { keyCode: 0, repeat: false, altKey: false, shiftKey: false }
    expect(enter({ alt: true })).toBeUndefined()
    expect(questionEnter({ ...key, key: " ", isComposing: false })).toBeUndefined()
    expect(questionEnter({ ...key, key: "Enter", isComposing: true })).toBeUndefined()
    expect(questionEnter({ ...key, key: "Enter", keyCode: 229, isComposing: false })).toBeUndefined()
  })
})
