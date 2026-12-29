import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@zonecode/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"])
  expect(prompt).not.toContain("${ZONECODE_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the edit tool for targeted changes to existing text files")
})

test("renders the Chinese system prompt and tool guidance for the zh locale", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"], "zh")
  expect(prompt).not.toContain("${ZONECODE_TOOL_GUIDANCE}")
  expect(prompt).toContain("使用简体中文回复")
  expect(prompt).toContain("使用 edit 工具对现有文本文件做局部修改")
  expect(prompt).not.toContain("Use the edit tool")
})
