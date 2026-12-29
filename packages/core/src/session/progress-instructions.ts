export * as SessionProgressInstructions from "./progress-instructions.js"

import { Progress } from "@zonecode/schema/progress"
import { Effect, Option, Schema } from "effect"
import { Instructions } from "../instructions/index.js"
import { InstructionEntry } from "./instruction-entry.js"
import type { SessionSchema } from "./schema.js"
import { PromptLocale } from "./prompt-locale.js"

const key = Instructions.Key.make("api/progress")

const render = (value: Progress.State | null) => {
  if (value === null) return EMPTY_TEMPLATE
  const list = (items: ReadonlyArray<string>) => (items.length === 0 ? "- (none)" : items.map((item) => `- ${item}`).join("\n"))
  const items =
    value.items.length === 0
      ? "- (none)"
      : value.items
          .map((item) => {
            const note = item.note ? ` — ${item.note}` : ""
            return `- [${item.status}] (${item.id}) ${item.content}${note}`
          })
          .join("\n")
  return [
    "<context key=\"progress\">",
    `Objective: ${value.objective || "(none)"}`,
    `Goal: ${value.goal || "(none)"}`,
    "Items:",
    items,
    "Next:",
    list(value.next),
    "Blockers:",
    list(value.blockers),
    "Decisions:",
    list(value.decisions),
    `Updated: ${new Date(value.updatedAt).toISOString()}`,
    "</context>",
  ].join("\n")
}

const EMPTY_TEMPLATE = [
  "<context key=\"progress\">",
  "No progress has been recorded yet for this session.",
  "In Build mode, use the `progress` tool to record your objective, goal, the full list of work items with their status, next steps, blockers and decisions.",
  "</context>",
].join("\n")

const EMPTY_TEMPLATE_ZH = [
  "<context key=\"progress\">",
  "本会话尚未记录任何进度。",
  "在 Build 模式下，使用 `progress` 工具记录你的目标、阶段目标、全部工作事项及其状态、下一步、阻塞项和决策。",
  "progress 中的所有自然语言字段（objective、goal、items 的 content 和 note、next、blockers、decisions）必须使用简体中文填写。",
  "</context>",
].join("\n")

const renderZh = (value: Progress.State | null) => {
  if (value === null) return EMPTY_TEMPLATE_ZH
  const list = (items: ReadonlyArray<string>) => (items.length === 0 ? "- （无）" : items.map((item) => `- ${item}`).join("\n"))
  const items =
    value.items.length === 0
      ? "- （无）"
      : value.items
          .map((item) => {
            const note = item.note ? ` — ${item.note}` : ""
            return `- [${item.status}] (${item.id}) ${item.content}${note}`
          })
          .join("\n")
  return [
    "<context key=\"progress\">",
    `总体目标：${value.objective || "（无）"}`,
    `阶段目标：${value.goal || "（无）"}`,
    "事项：",
    items,
    "下一步：",
    list(value.next),
    "阻塞项：",
    list(value.blockers),
    "决策：",
    list(value.decisions),
    `更新时间：${new Date(value.updatedAt).toISOString()}`,
    "（所有自然语言字段必须使用简体中文填写。）",
    "</context>",
  ].join("\n")
}

export const source = (
  sessionID: SessionSchema.ID,
  entries: InstructionEntry.Interface,
  locale: PromptLocale = "en",
) =>
  Instructions.make<Progress.State | null>({
    key,
    codec: Schema.toCodecJson(Schema.Union([Progress.State, Schema.Null])),
    read: entries.list(sessionID).pipe(
      Effect.map((list) => {
        const entry = list.find((item) => item.key === "progress")
        if (!entry) return null
        const decoded = Schema.decodeUnknownOption(Progress.State)(entry.value)
        return Option.getOrUndefined(decoded) ?? null
      }),
    ),
    render: {
      initial: locale === "zh" ? renderZh : render,
      changed: (_previous, value) => (locale === "zh" ? renderZh(value) : render(value)),
      removed: () =>
        locale === "zh" ? "本会话的进度已不再适用，请忽略。" : "The session progress no longer applies. Disregard it.",
    },
  })
