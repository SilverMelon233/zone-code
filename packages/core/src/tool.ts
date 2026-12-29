export * as Tool from "./tool.js"
export {
  CallID,
  Content,
  Error,
  FileContent,
  RegistrationError,
  TextContent,
} from "@zonecode/schema/tool"
export type {
  Calls,
  Context,
  Execute,
  Info,
  Metadata,
  Namespace,
  Options,
  Result,
} from "@zonecode/schema/tool"

import { ToolDefinition, type ToolCall } from "@zonecode/ai/effect"
import { RegistrationError, Tool } from "@zonecode/schema/tool"
import { Identifier } from "@zonecode/schema/identifier"
import { isRecord } from "@zonecode/util/record"
import { Context, Effect, Layer, Result, SchemaIssue, Stream, Types } from "effect"
import { makeLocationNode } from "@zonecode/util/effect/app-node"
import type { Agent } from "./agent.js"
import { Flag } from "./flag.js"
import { Image } from "./image.js"
import { Mime } from "./mime.js"
import { Permission } from "./permission.js"
import { PermissionPolicy } from "./permission/policy.js"
import { PluginHooks } from "./plugin/hooks.js"
import { SessionMessage } from "./session/message.js"
import { SessionSchema } from "./session/schema.js"
import { State } from "./state.js"
import { definition, effectiveName, execute, normalizedName, normalizeContent } from "./tool/runtime.js"

type RegisteredTool = Tool.Info & { readonly id: string }

export interface Editor {
  readonly list: () => readonly RegisteredTool[]
  readonly get: (id: string) => RegisteredTool | undefined
  readonly namespace: (namespace: Tool.Namespace) => void
  readonly add: <
    Input extends Tool.ValueSchema<any> = Tool.ValueSchema<any>,
    Output extends Tool.ValueSchema<any> | undefined = undefined,
  >(
    tool: Tool.Info<Input, Output>,
  ) => void
  readonly update: (id: string, update: (tool: Types.Mutable<Tool.Info>) => void) => void
  readonly remove: (id: string) => void
}

type Data = {
  tools: Map<string, RegisteredTool>
  definitions: Map<string, ToolDefinition>
  namespaces: Map<string, Tool.Namespace>
  errors: { kind: "tool" | "namespace"; name: string; namespace?: string; error: RegistrationError }[]
}

export interface Policy {
  readonly hidden?: ReadonlySet<string>
  readonly direct?: ReadonlySet<string>
  /** When set, only these tools are exposed (used for forced tool calls). */
  readonly only?: ReadonlySet<string>
}

export interface SnapshotOptions {
  /** Tools hidden from this request or panics forced to be exposed directly. */
  readonly tools?: Policy
}

export interface Interface extends State.Transformable<Editor> {
  readonly list: () => Effect.Effect<ReadonlyArray<RegisteredTool>>
  readonly snapshot: (policy?: PermissionPolicy.Policy, options?: SnapshotOptions) => Effect.Effect<Snapshot>
}

export interface NormalizedResult extends Tool.Result {
  readonly content: ReadonlyArray<Tool.Content>
}

export interface Snapshot {
  readonly definitions: ReadonlyArray<ToolDefinition>
  readonly execute: (input: {
    readonly sessionID: SessionSchema.ID
    readonly agent: Agent.ID
    readonly messageID: SessionMessage.ID
    readonly call: ToolCall
    readonly progress?: (update: Tool.Metadata) => Effect.Effect<void>
    readonly cancel?: Effect.Effect<void>
    /** Surviving request definitions, keyed by the names advertised after session context hooks. */
    readonly definitions?: ReadonlyMap<string, ToolDefinition>
    readonly readOnly?: boolean
  }) => Effect.Effect<NormalizedResult, Tool.Error>
}

export class Service extends Context.Service<Service, Interface>()("@zonecode/Tool") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    const image = yield* Image.Service
    const permission = yield* Permission.Service
    const flags = yield* Flag.Service

    type NormalizedItem = Tool.Content | "decode" | "size"
    const normalizeImages = Effect.fnUntraced(function* (content: ReadonlyArray<Tool.Content>) {
      const normalized = yield* Effect.forEach(content, (item): Effect.Effect<NormalizedItem> => {
        if (item.type !== "file") return Effect.succeed(item)
        const declared = Mime.essence(item.mime)
        if (!declared.startsWith("image/")) return Effect.succeed(item)
        const base64 = /^data:[^,]*;base64,(.*)$/s.exec(item.uri)?.[1]
        if (base64 === undefined) return Effect.succeed(item)
        if (!Mime.isValidBase64(base64)) return Effect.succeed("decode" as const)
        const detected = Mime.detectMediaFromBase64(base64)
        if (detected !== undefined && !detected.startsWith("image/")) return Effect.succeed("decode" as const)
        const mime = detected ?? declared
        const fallback = mime === item.mime ? item : { ...item, uri: `data:${mime};base64,${base64}`, mime }
        const resource = item.name ?? `${mime} tool output`
        return image.normalize(resource, { uri: resource, content: base64, encoding: "base64", mime }).pipe(
          Effect.map((result) => ({
            ...item,
            uri: `data:${result.mime};base64,${result.content}`,
            mime: result.mime,
          })),
          Effect.catchTag("Image.ResizerUnavailableError", () => Effect.succeed(fallback)),
          Effect.catchTag("Image.DecodeError", () => Effect.succeed("decode" as const)),
          Effect.catchTag("Image.SizeError", () => Effect.succeed("size" as const)),
        )
      })
      const note = (reason: "decode" | "size", text: string) => {
        const count = normalized.filter((item) => item === reason).length
        if (count === 0) return []
        return [{ type: "text" as const, text: `[${count} image${count === 1 ? "" : "s"} omitted: ${text}]` }]
      }
      return [
        ...normalized.filter((item) => typeof item !== "string"),
        ...note("decode", "could not be decoded."),
        ...note("size", "could not be resized below the image size limit."),
      ]
    })

    const toResult = <A, R>(effect: Effect.Effect<A, Tool.Error, R>) =>
      effect.pipe(
        Effect.map((value) => Result.succeed(value)),
        Effect.catchTag("Tool.Error", (failure) => Effect.succeed(Result.fail(failure))),
      )

    const hookEvent = (
      name: string,
      info: Tool.Info | undefined,
      input: unknown,
      context: Tool.Context,
    ) => ({
      tool: name,
      ...(info === undefined ? {} : { info }),
      sessionID: context.sessionID,
      agent: context.agent,
      messageID: context.messageID,
      id: context.id,
      input,
    })

    const beforeExecute = (name: string, info: Tool.Info | undefined, input: unknown, context: Tool.Context) =>
      hooks.trigger("tool", "execute.before", hookEvent(name, info, input, context))

    const fail = Effect.fnUntraced(function* (
      tool: Tool.Info,
      name: string,
      input: unknown,
      context: Tool.Context,
      failure: Tool.Error,
    ): Effect.fn.Return<never, Tool.Error> {
      const afterEvent: PluginHooks.Domains["tool"]["execute.after"] = {
        ...hookEvent(name, tool, input, context),
        status: "error",
        error: failure,
      }
      yield* hooks.trigger("tool", "execute.after", afterEvent)
      return yield* normalizeToolError(afterEvent.error)
    })

    const complete = Effect.fnUntraced(function* (
      tool: Tool.Info,
      name: string,
      input: unknown,
      context: Tool.Context,
      execution: Result.Result<NormalizedResult, Tool.Error>,
    ) {
      if (Result.isFailure(execution)) return yield* fail(tool, name, input, context, execution.failure)
      const afterEvent: PluginHooks.Domains["tool"]["execute.after"] = {
        ...hookEvent(name, tool, input, context),
        status: "completed",
        result: {
          ...(execution.success.output === undefined ? {} : { output: execution.success.output }),
          content: execution.success.content,
          ...(execution.success.metadata === undefined ? {} : { metadata: execution.success.metadata }),
        },
      }
      yield* hooks.trigger("tool", "execute.after", afterEvent)
      const afterContent = yield* normalizeImages(normalizeContent(afterEvent.result.content, afterEvent.result.output))
      return {
        ...(afterEvent.result.output === undefined ? {} : { output: afterEvent.result.output }),
        content: afterContent,
        ...(afterEvent.result.metadata === undefined ? {} : { metadata: afterEvent.result.metadata }),
      }
    })

    const annotateCall = (name: string, id: Tool.CallID, context: Pick<Tool.Context, "sessionID" | "agent">) =>
      Effect.annotateCurrentSpan({
        "gen_ai.tool.name": name,
        "gen_ai.tool.call.id": id,
        "session.id": context.sessionID,
        "gen_ai.agent.name": context.agent,
      })

    const executeTool = Effect.fn("Tool.execute")(function* (
      tool: Tool.Info,
      name: string,
      input: unknown,
      context: Tool.Context,
      reachable: ReadonlyMap<string, Tool.Info>,
    ) {
      yield* annotateCall(name, context.id, context)
      const execution = yield* execute(tool, input, { ...context, tool: calls(reachable, context) }).pipe(toResult)
      return yield* complete(tool, name, input, context, execution)
    })

    const run = Effect.fnUntraced(function* (
      tools: ReadonlyMap<string, Tool.Info>,
      tool: Tool.Info,
      name: string,
      input: unknown,
      context: Tool.Context,
      reachable: ReadonlyMap<string, Tool.Info> = tools,
    ) {
      const event = yield* beforeExecute(name, tool, input, context)
      const selected = event.tool === name ? tool : tools.get(event.tool)
      if (!selected) return yield* new Tool.Error({ message: `Tool is not available for this request: ${event.tool}` })
      return yield* executeTool(selected, event.tool, event.input, context, reachable)
    })

    const calls = (tools: ReadonlyMap<string, Tool.Info>, parent: Tool.Context): Tool.Calls => ({
      call: (name, input) =>
        Effect.gen(function* () {
          const found = findTool(tools, name)
          if (!found) return yield* new Tool.Error({ message: `No tool named "${name}" is available to this call.` })
          const id = Tool.CallID.make(`call_${Identifier.ascending()}`)
          yield* permission.nested(id, parent.id)
          return yield* run(tools, found.registration, found.id, input, {
            ...parent,
            id,
            progress: () => Effect.void,
            cancel: undefined,
          })
        }).pipe(Effect.scoped),
    })

    const state = State.create<Data, Editor>({
      name: "tool",
      initial: () => ({
        tools: new Map(),
        definitions: new Map(),
        namespaces: new Map(),
        errors: [],
      }),
      editor: (editor) => ({
        list: () => Array.from(editor.tools.values()),
        get: (id) => editor.tools.get(id),
        namespace: (namespace) => {
          const error = namespaceError(namespace.name)
          if (error) {
            editor.errors.push({ kind: "namespace", name: namespace.name, namespace: namespace.name, error })
            return
          }
          editor.namespaces.set(namespace.name, { ...namespace })
        },
        add: (tool) => {
          const id = effectiveName(tool)
          commit(editor, id, { ...tool, id })
        },
        update: (id, update) => {
          const current = editor.tools.get(id)
          if (!current) return
          const draft: Types.Mutable<RegisteredTool> = { ...current }
          update(draft)
          draft.name = current.name
          draft.id = id
          if (draft.options?.namespace !== current.options?.namespace)
            draft.options = { ...draft.options, namespace: current.options?.namespace }
          commit(editor, id, draft)
        },
        remove: (id) => {
          editor.tools.delete(id)
          editor.definitions.delete(id)
        },
      }),
      notify: (value) =>
        Effect.forEach(
          value.errors,
          ({ kind, name, namespace, error }) =>
            Effect.logError(`Skipping invalid ${kind} registration`, {
              name,
              namespace,
              error: error.message,
            }),
          { discard: true },
        ),
    })

    yield* flags.changes().pipe(
      Stream.runForEach(() => state.reload()),
      Effect.forkScoped({ startImmediately: true }),
    )

    return Service.of({
      transform: state.transform,
      reload: state.reload,
      list: () => Effect.sync(() => Array.from(state.get().tools.values())),
      snapshot: Effect.fn("Tool.snapshot")((input, options) =>
        Effect.gen(function* () {
          const policy = input ?? PermissionPolicy.empty
          const data = state.get()
          const hidden = options?.tools?.hidden
          const only = options?.tools?.only
          const direct = new Map<string, Tool.Info>()
          for (const [name, tool] of data.tools) {
            if (hidden?.has(name)) continue
            if (only && !only.has(name)) continue
            if (PermissionPolicy.isActionDenied(policy, tool.options?.permission ?? name)) continue
            direct.set(name, tool)
          }
          return {
            definitions: Array.from(direct)
              .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
              .map(([name]) => data.definitions.get(name)!),
            execute: Effect.fnUntraced(function* (input: Parameters<Snapshot["execute"]>[0]) {
              const reachable = direct
              const context: Omit<Tool.Context, "tool"> = {
                sessionID: input.sessionID,
                agent: input.agent,
                messageID: input.messageID,
                id: Tool.CallID.make(input.call.id),
                progress: input.progress ?? (() => Effect.void),
                cancel: input.cancel,
                ...(input.readOnly ? { readOnly: true } : {}),
              }
              const call: Tool.Context = { ...context, tool: calls(reachable, { ...context, tool: undefined as never }) }
              const initialName = input.definitions?.get(input.call.name)?.name ?? input.call.name
              const initial = direct.get(initialName)
              const event = yield* beforeExecute(input.call.name, initial, input.call.input, call)
              const requested = input.definitions?.get(event.tool)
              if (!requested && input.definitions && direct.has(event.tool))
                return yield* new Tool.Error({ message: `Tool is not available for this request: ${event.tool}` })
              const name = requested?.name ?? event.tool
              const tool = direct.get(name)
              if (tool) return yield* executeTool(tool, name, event.input, call, reachable)
              return yield* new Tool.Error({
                message: `No tool named "${name}" is currently available. Please use a tool from the available tool list.`,
              })
            }),
          }
        }),
      ),
    })
  }),
)

function normalizeToolError(error: unknown): Tool.Error {
  if (error instanceof Tool.Error) return error
  if (isRecord(error) && typeof error.message === "string") {
    return new Tool.Error({
      message: error.message,
      ...(error.error === undefined ? {} : { error: error.error }),
      ...(isRecord(error.metadata) ? { metadata: error.metadata } : {}),
    })
  }
  return new Tool.Error({ message: error instanceof globalThis.Error ? error.message : String(error) })
}

function commit(editor: Data, id: string, input: RegisteredTool) {
  const tool = {
    ...input,
    input: input.input === undefined || input.input === null ? {} : input.input,
    options: input.options && { ...input.options },
  }
  const registered = register(id, tool)
  if (Result.isFailure(registered)) {
    editor.errors.push({ kind: "tool", name: tool.name, namespace: tool.options?.namespace, error: registered.failure })
    return
  }
  editor.tools.set(id, tool)
  editor.definitions.set(id, registered.success)
}

const findTool = (tools: ReadonlyMap<string, Tool.Info>, name: string) => {
  for (const [id, tool] of tools) {
    if (id === name || qualifiedName(tool) === name) return { id, registration: tool }
  }
}

export const qualifiedName = (tool: Pick<Tool.Info, "name" | "options">) =>
  tool.options?.namespace === undefined ? normalizedName(tool) : `${tool.options.namespace}.${normalizedName(tool)}`

const formatSchemaIssue = SchemaIssue.makeFormatterDefault()

function schemaMakeError(error: unknown) {
  if (error instanceof Error && SchemaIssue.isIssue(error.cause)) return formatSchemaIssue(error.cause)
  return error instanceof Error ? error.message : String(error)
}

const isSchemaValue = (value: unknown) => (typeof value === "object" && value !== null) || typeof value === "function"

function namespaceError(name: string) {
  if (name.split(".").every((segment) => /^[A-Za-z0-9_-]+$/.test(segment))) return
  return new RegistrationError({ name, message: `Invalid tool namespace: ${JSON.stringify(name)}` })
}

function register(id: string, tool: RegisteredTool): Result.Result<ToolDefinition, RegistrationError> {
  const namespace = tool.options?.namespace
  if (namespace !== undefined) {
    const error = namespaceError(namespace)
    if (error) return Result.fail(error)
  }
  if (typeof tool.name !== "string" || tool.name.length === 0)
    return Result.fail(new RegistrationError({ name: id, message: "Tool name must be a non-empty string" }))
  if (!isSchemaValue(tool.input))
    return Result.fail(
      new RegistrationError({ name: id, message: `Invalid tool definition ${id}: input must be a schema` }),
    )
  const direct = Result.try({
    try: () => ToolDefinition.make(definition(tool)),
    catch: (error) =>
      new RegistrationError({ name: id, message: `Invalid tool definition ${id}: ${schemaMakeError(error)}` }),
  })
  if (Result.isFailure(direct)) return Result.fail(direct.failure)
  return direct
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [PluginHooks.node, Image.node, Permission.node, Flag.node],
})
