import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@zonecode/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["patch", "read", "shell"])
  expect(prompt).not.toContain("${ZONECODE_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the `patch` tool to create, modify, delete, or move files")
  expect(prompt).toContain("Use the `read` and `patch` tools for reading and editing files")
})

test("renders the Chinese system prompt and tool guidance for the zh locale", () => {
  const prompt = SessionSystemPrompt.make(["patch", "read", "shell"], "zh")
  expect(prompt).not.toContain("${ZONECODE_TOOL_GUIDANCE}")
  expect(prompt).toContain("使用简体中文回复")
  expect(prompt).toContain("读取和修改文件请使用 `read` 和 `patch` 工具")
  expect(prompt).not.toContain("Use the `patch` tool")
})
