export * as SessionSystemPrompt from "./system-prompt.js"

import PROMPT from "./runner/prompt/system.txt"
import { PromptLocale } from "./prompt-locale.js"

export const PARALLEL_TOOLS_LINE =
  "- Run independent tool calls in parallel. They run at the same time, so they can't depend on each other."

export function make(tools: string[], locale: PromptLocale = "en") {
  return render(locale === "zh" ? PromptLocale.SYSTEM_PROMPT_ZH : PROMPT, tools, locale)
}

export function render(prompt: string, tools: string[], locale: PromptLocale = "en") {
  const guidance = locale === "zh" ? PromptLocale.TOOL_GUIDANCE_ZH : PromptLocale.TOOL_GUIDANCE
  const instructions: string[] = []
  if (tools.includes("shell")) instructions.push(...guidance.shell)
  if (tools.includes("write")) instructions.push(...guidance.write)
  if (tools.includes("edit")) instructions.push(...guidance.edit)
  return prompt.replace("${ZONECODE_TOOL_GUIDANCE}", instructions.join("\n"))
}
