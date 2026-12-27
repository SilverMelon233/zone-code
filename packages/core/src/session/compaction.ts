export * as SessionCompaction from "./compaction.js"

import { type ContentPart, type LLMRequest, Message, type ToolEntry } from "@opencode/ai/effect"
import { Money } from "@opencode/schema/money"
import type { SessionError } from "@opencode/schema/session-error"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Context, Effect, Layer } from "effect"
import { Bus } from "../bus.js"
import { aiClient } from "../effect/app-node-platform.js"
import { Database } from "../database/database.js"
import { Job } from "../job.js"
import { Model } from "../model.js"
import { State } from "../state.js"
import { Token } from "../util/token.js"
import { SessionCompactionDeterministic as Deterministic } from "./compaction-deterministic.js"
import type { SessionContext } from "./context.js"
import { SessionEvent } from "./event.js"
import { SessionHistory } from "./history.js"
import type { SessionMessage } from "./message.js"
import { SessionModelRequest } from "./model-request.js"
import { SessionRunnerModel } from "./runner/model.js"
import { toLLMMessages } from "./runner/to-llm-message.js"
import { SessionStore } from "./store.js"

export type Settings = {
  auto: boolean
  /** Room kept free below the model's limits before compacting: a share such as "20%", or tokens. Unset keeps 15%, and at least 16k, free. */
  buffer?: number | string
  /** Tokens of recent conversation kept verbatim beside the summary. Retained for config compatibility. */
  keep: number
  /** Summarize in the background as the context nears the threshold. Retained for config compatibility. */
  background: boolean
  /** Overrides the window fraction for the verbatim tail (tests). */
  tailTokens?: number
  /** Overrides the window fraction for the folded prefix (tests). */
  foldTokens?: number
}

export type Editor = {
  configure: (settings: Partial<Settings>) => void
}

/** A prompt's size: `measured` is what the provider reported at the latest response, `estimated` is the text since. */
export type Estimate = { readonly measured: number; readonly estimated: number }

export type Trigger =
  /** `overflow`: the provider just rejected this context as too long. `estimate` is `estimatePrompt(context)`. */
  | { readonly reason: "auto" | "overflow"; readonly context: SessionContext.Loaded; readonly estimate?: Estimate }
  /** `inputID` is the `/compact` inbox item, whose message shows the outcome. */
  | { readonly reason: "manual"; readonly context: SessionContext.Loaded; readonly inputID: SessionMessage.ID }

export type Outcome =
  /** Only `auto` skips: the context fits, or automatic compaction is off. */
  | { readonly status: "skipped" }
  | { readonly status: "completed" }
  | { readonly status: "failed"; readonly error: SessionError.Error }

export interface Interface extends State.Transformable<Editor> {
  readonly compact: (trigger: Trigger) => Effect.Effect<Outcome>
  /**
   * Kept for runner compatibility. Deterministic compaction has no background summary to precompute.
   */
  readonly precompute: <E>(
    context: Effect.Effect<SessionContext.Loaded, E>,
    estimate?: Estimate,
  ) => Effect.Effect<void, E>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionCompaction") {}

const RESERVE_MIN = 16_000
const RESERVE_SHARE = 0.15
const IMAGE_TOKEN_ESTIMATE = 1_500
const PDF_TOKEN_ESTIMATE = 2_000
const VIDEO_BASE64_PER_TOKEN = 500
const AUDIO_BASE64_PER_TOKEN = 650

/**
 * The prompt used by the old LLM-based compaction. Kept as an exported function because tests
 * and plugins may still reference it, but deterministic compaction never calls a model.
 */
export const buildPrompt = (update: boolean, legacy = false) => {
  const shared = [
    "Summarize only what the user and the assistant said and did.",
    "Do not continue the task or call tools.",
    "Return only the structured summary in the requested format.",
  ]
  return [
    update ? "Update the existing checkpoint in the conversation above into one consolidated summary." : "Summarize the conversation above.",
    ...(legacy ? ["The existing checkpoint was written with an earlier format."] : []),
    ...shared,
  ].join("\n\n")
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const state = State.create<Settings, Editor>({
      name: "session-compaction",
      initial: () => ({ auto: true, keep: 15_000, background: true }),
      editor: (settings) => ({
        configure: (update) => {
          Object.assign(settings, update)
        },
      }),
    })

    const due = (context: SessionContext.Loaded, ceiling: number, estimate?: Estimate) => {
      const messages = context.messages
      // A compaction just completed; let the runner rebuild the request from it first.
      const last = messages.at(-1)
      if (last?.type === "compaction" && last.status === "completed") return false
      // An encrypted native window estimates as nothing, so wait for a response to measure it.
      const measured = messages.findLastIndex((message) => hasMeasuredPrompt(message, context.model.ref))
      if (measured < messages.findLastIndex(SessionHistory.isNativeCompaction)) return false
      return total(estimate ?? estimatePrompt(context)) >= ceiling
    }

    const compact = Effect.fn("SessionCompaction.compact")(function* (trigger: Trigger): Effect.fn.Return<Outcome> {
      const settings = state.get()
      const context = trigger.context
      // Only the user compacts when automatic compaction is off, overflow included.
      if (trigger.reason !== "manual" && !settings.auto) return { status: "skipped" }
      if (
        trigger.reason === "auto" &&
        !due(context, calculateCeiling(context.model.limit, settings.buffer), trigger.estimate)
      )
        return { status: "skipped" }

      const sessionID = context.session.id
      const reason = trigger.reason === "manual" ? ("manual" as const) : ("auto" as const)
      if (trigger.reason !== "manual")
        yield* bus.publish(SessionEvent.Compaction.Started, { sessionID, reason: "auto" })

      const window = context.model.limit.context
      const budget = Deterministic.budgets(window)
      const tail = settings.tailTokens && settings.tailTokens > 0 ? settings.tailTokens : budget.tail
      const fold = settings.foldTokens && settings.foldTokens > 0 ? settings.foldTokens : budget.fold
      const { entries, snippets } = Deterministic.foldEntries(context.messages)
      const split = Deterministic.splitScan(entries, tail, fold)
      const unavailable = { type: "compaction.unavailable" as const, message: "Nothing to compact yet" }
      const fail = (error: SessionError.Error): Effect.Effect<Outcome> =>
        bus
          .publish(SessionEvent.Compaction.Failed, {
            sessionID,
            reason,
            inputID: trigger.reason === "manual" ? trigger.inputID : undefined,
            error,
          })
          .pipe(Effect.as({ status: "failed" as const, error }))
      if (split.folded.length === 0) return yield* fail(unavailable)
      const summary = Deterministic.foldQA(split.folded, snippets)
      if (!summary) return yield* fail(unavailable)
      const foldedTokens = split.folded.reduce((sum, entry) => sum + Deterministic.entryCost(entry), 0)
      const metadata = {
        keepID: split.tail[0]?.id,
        folded_count: split.folded.length,
        folded_tokens: foldedTokens,
      }
      yield* bus.publish(
        SessionEvent.Compaction.Ended,
        {
          sessionID,
          reason,
          model: context.model.ref,
          credentialID: context.model.credentialID,
          text: summary,
          cost: Money.USD.zero,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        { metadata },
      )
      return { status: "completed" }
    })

    const precompute = Effect.fn("SessionCompaction.precompute")(function* <E>(
      _load: Effect.Effect<SessionContext.Loaded, E>,
      _given?: Estimate,
    ) {
      // Deterministic compaction is synchronous and cheap, so there is no background summary to precompute.
      return
    })

    return Service.of({
      transform: state.transform,
      reload: state.reload,
      // A manual compaction settles through its `/compact` inbox item, which the runner owns.
      compact: (trigger) => compact(trigger),
      precompute,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, Database.node, Job.node, aiClient, Model.node, SessionModelRequest.node, SessionRunnerModel.node, SessionStore.node],
})

export const promptTokens = (tokens: { input: number; cache: { read: number; write: number } }) =>
  tokens.input + tokens.cache.read + tokens.cache.write

const total = (estimate: Estimate) => estimate.measured + estimate.estimated

export const estimateContext = (context: SessionContext.Loaded) => total(estimatePrompt(context))

/** The size of the prompt `context` sends. */
export const estimatePrompt = (context: SessionContext.Loaded): Estimate => {
  const anchorIndex = context.messages.findLastIndex((message) => hasMeasuredPrompt(message, context.model.ref))
  const anchor = context.messages[anchorIndex]
  const base = transcript(context, context.messages.slice(Math.max(0, anchorIndex)))
  const sent = SessionModelRequest.boundMedia(
    SessionModelRequest.unsupportedParts(
      base.messages,
      context.model.capabilities,
      context.model.model.provider,
      context.model.model.api.name,
    ),
  )
  const unmeasured = sent.filter((message) => message.role !== "assistant" || message.id !== anchor?.id)

  if (anchor?.type !== "assistant" || !anchor.tokens)
    return {
      measured: 0,
      estimated: estimateRequest({ system: base.system, tools: context.tools.definitions, messages: unmeasured }),
    }

  const tokens = anchor.tokens
  return {
    measured: tokens.input + tokens.cache.read + tokens.cache.write + tokens.output + tokens.reasoning,
    estimated: unmeasured.reduce((sum, message) => sum + estimateMessage(message), 0),
  }
}

export const calculateCeiling = (limit: SessionContext.Loaded["model"]["limit"], buffer: Settings["buffer"]) => {
  const window = inputWindow(limit)
  if (window <= 0) return Number.POSITIVE_INFINITY
  const tokens = typeof buffer === "string" ? Math.round((window * Number.parseFloat(buffer)) / 100) : buffer
  if (tokens !== undefined && tokens < window) return window - tokens
  return window - Math.max(Math.floor(window * RESERVE_SHARE), window >= 2 * RESERVE_MIN ? RESERVE_MIN : 0)
}

export const inputWindow = (limit: SessionContext.Loaded["model"]["limit"]) =>
  limit.input && limit.context ? Math.min(limit.input, limit.context) : limit.input || limit.context

const hasMeasuredPrompt = (message: SessionMessage.Info, model: SessionContext.Loaded["model"]["ref"]) =>
  message.type === "assistant" &&
  message.model.providerID === model.providerID &&
  !message.error &&
  message.tokens !== undefined &&
  promptTokens(message.tokens) > 0

const transcript = (context: SessionContext.Loaded, messages: ReadonlyArray<SessionMessage.Info>) =>
  SessionModelRequest.baseTranscript({
    agent: context.agent.info,
    model: context.model,
    tools: context.tools,
    initial: context.initial,
    messages,
    attachmentPaths: context.attachmentPaths,
  })

const estimateRequest = (request: Pick<LLMRequest, "system" | "tools" | "messages">) =>
  request.system.reduce((sum, part) => sum + Token.estimate(part.text), 0) +
  request.tools.reduce((sum, tool) => sum + estimateTool(tool), 0) +
  request.messages.reduce((sum, message) => sum + estimateMessage(message), 0)

const estimateTool = (tool: ToolEntry): number => {
  if (tool.type === "tool") return Token.estimate(tool.name + tool.description + JSON.stringify(tool.inputSchema))
  return (
    Token.estimate(tool.name + (tool.description ?? "")) +
    tool.tools.reduce((sum, entry) => sum + estimateTool(entry), 0)
  )
}

const estimateMessage = (message: Message) => message.content.reduce((sum, part) => sum + estimatePart(part), 0)

export const estimatePart = (part: ContentPart): number => {
  if (part.type === "compaction") return Token.estimate(part.text ?? "")
  if (part.type === "effort") return 0
  if (part.type === "text" || part.type === "reasoning") return Token.estimate(part.text)
  if (part.type === "media") return estimateMedia(part.media.mediaType, SessionModelRequest.mediaBytes(part.media))
  if (part.type === "tool-call") return Token.estimate(part.name + (JSON.stringify(part.input) ?? ""))

  if (part.result.type === "content")
    return part.result.value.reduce(
      (sum, content) =>
        sum +
        (content.type === "text" ? Token.estimate(content.text) : estimateMedia(content.mime, content.uri.length)),
      0,
    )
  const value = part.result.value
  return Token.estimate(typeof value === "string" ? value : (JSON.stringify(value) ?? ""))
}

export const estimateMedia = (mime: string, base64Length: number) => {
  const type = mime.toLowerCase()
  if (type.startsWith("image/")) return IMAGE_TOKEN_ESTIMATE
  if (type === "application/pdf") return PDF_TOKEN_ESTIMATE
  if (type.startsWith("video/")) return Math.max(IMAGE_TOKEN_ESTIMATE, Math.ceil(base64Length / VIDEO_BASE64_PER_TOKEN))
  if (type.startsWith("audio/")) return Math.ceil(base64Length / AUDIO_BASE64_PER_TOKEN)
  return 0
}

/** Keep whole user messages and automation tasks within the token budget. */
export const recentUserMessages = (
  messages: ReadonlyArray<SessionMessage.Info>,
  model: Pick<SessionContext.Loaded["model"], "ref" | "capabilities" | "model">,
  keep: number,
) => {
  if (keep <= 0) return []
  const sendable = SessionModelRequest.boundMedia(taskInputMessages(messages, model))
  return sendable.slice(oldestToDrop(sendable, estimateMessage, keep))
}

const taskInputMessages = (
  messages: ReadonlyArray<SessionMessage.Info>,
  model: Pick<SessionContext.Loaded["model"], "ref" | "capabilities" | "model">,
) => {
  const users = messages
    .filter((message) => message.type === "user" || (message.type === "synthetic" && message.metadata?.source === "automation"))
    .map((message) => ({ ...message, skills: undefined }))
  return SessionModelRequest.unsupportedParts(
    toLLMMessages(users, model.ref),
    model.capabilities,
    model.model.provider,
    model.model.api.name,
  )
}

const oldestToDrop = <T>(items: ReadonlyArray<T>, size: (item: T) => number, budget: number) => {
  let total = 0
  let start = items.length
  while (start > 0) {
    const next = total + size(items[start - 1]!)
    if (next > budget) break
    total = next
    start--
  }
  return start
}
