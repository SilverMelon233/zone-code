export * as Agent from "./client.js"

import { Cause, Effect, Queue, Schema, Stream } from "effect"
import type { Scope } from "effect"
import os from "node:os"
import net from "node:net"
import path from "node:path"
import { readFileSync } from "node:fs"
import { parse as parseJsonc } from "jsonc-parser"
import type { EnvironmentDriver } from "../environment/driver.js"
import { Machine } from "../machine/index.js"
import { Link } from "../machine/link.js"
import { FromWorker, Hello, ToWorker } from "../machine/wire.js"
import { WorkerClient } from "../machine/worker-client.js"

/**
 * Zone agent client.
 *
 * A zone agent speaks the worker wire protocol (machine/wire.ts, wire-v3 JSON
 * messages) framed as 4-byte big-endian length + UTF-8 JSON. The transport is
 * either:
 *   - a Unix socket (`/root/zones/agents/<zone>.sock`), or
 *   - a WebSocket URL (`ws://agent.<zone>.sandbox.<domain>?token=...`), which
 *     lets a zonecode control plane run outside the zone pod.
 *
 * The same agent runs inside a zone managed by zone-daemon (`zone-daemon
 * __agent`) and standalone on any Linux machine (`zone-daemon agent`), so
 * zonecode has no dependency on zone-daemon.
 */

/** Workspace IDs keep the `wrk_zone_<agent>` convention. */
export const agentIDPrefix = "wrk_zone_"

export const defaultAgentDir = "/root/zones/agents"

export class AgentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AgentError"
  }
}

export const agentOfWorkspace = (workspaceID: string): string | undefined => {
  if (!workspaceID.startsWith(agentIDPrefix)) return undefined
  const name = workspaceID.slice(agentIDPrefix.length)
  return name.length > 0 ? name : undefined
}

export const workspaceOfAgent = (agent: string): string => `${agentIDPrefix}${agent}`

export interface AgentEndpoint {
  /** `unix:<path>` or `ws(s)://...` (or `http(s)://...`, upgraded to ws). */
  readonly url: string
  readonly token?: string
}

/** `zone_agents` section of `~/.config/zonecode/zonecode.jsonc`. */
export interface ZoneAgentsConfig {
  readonly dir?: string
  readonly url?: string
  readonly token?: string
  readonly token_dir?: string
  readonly agents?: Record<string, string>
}

/** Path of the global zonecode config file (`~/.config/zonecode/zonecode.jsonc`, falling back to `.json`). */
export const globalConfigPath = (home: string = os.homedir()): string => {
  const dir = path.join(home, ".config", "zonecode")
  const jsonc = path.join(dir, "zonecode.jsonc")
  const json = path.join(dir, "zonecode.json")
  try {
    readFileSync(jsonc)
    return jsonc
  } catch {
    return json
  }
}

/**
 * Reads `zone_agents` from the global `~/.config/zonecode/zonecode.jsonc`.
 * Zone agent configuration never comes from environment variables.
 */
export const readZoneAgentsConfig = (home?: string): ZoneAgentsConfig => {
  try {
    const parsed = parseJsonc(readFileSync(globalConfigPath(home), "utf8"), [], { allowTrailingComma: true }) as
      | Record<string, unknown>
      | undefined
    const section = parsed?.zone_agents
    if (!section || typeof section !== "object" || Array.isArray(section)) return {}
    const raw = section as Record<string, unknown>
    const agents: Record<string, string> = {}
    if (raw.agents && typeof raw.agents === "object" && !Array.isArray(raw.agents)) {
      for (const [name, value] of Object.entries(raw.agents as Record<string, unknown>)) {
        if (typeof value === "string" && value.length > 0) agents[name] = value
      }
    }
    return {
      ...(typeof raw.dir === "string" && raw.dir.length > 0 ? { dir: raw.dir } : {}),
      ...(typeof raw.url === "string" && raw.url.length > 0 ? { url: raw.url } : {}),
      ...(typeof raw.token === "string" && raw.token.length > 0 ? { token: raw.token } : {}),
      ...(typeof raw.token_dir === "string" && raw.token_dir.length > 0 ? { token_dir: raw.token_dir } : {}),
      ...(Object.keys(agents).length > 0 ? { agents } : {}),
    }
  } catch {
    return {}
  }
}

const readTokenFile = (agent: string, config: ZoneAgentsConfig): string | undefined => {
  try {
    const dir = config.token_dir || config.dir || defaultAgentDir
    const token = readFileSync(path.join(dir, `${agent}.token`), "utf8").trim()
    return token || undefined
  } catch {
    return undefined
  }
}

/** Resolve an agent name to its endpoint (Unix socket or WebSocket URL) from `zonecode.jsonc`. */
export const endpointFor = (agent: string, config: ZoneAgentsConfig = readZoneAgentsConfig()): AgentEndpoint => {
  const dir = config.dir || defaultAgentDir
  const raw = config.agents?.[agent] ?? (config.url ? config.url.replaceAll("{zone}", agent) : undefined)
  const token = config.token || readTokenFile(agent, config)
  if (!raw) return { url: `unix:${dir}/${agent}.sock`, ...(token ? { token } : {}) }
  if (raw.startsWith("unix:")) return { url: raw, ...(token ? { token } : {}) }
  if (raw.startsWith("/")) return { url: `unix:${raw}`, ...(token ? { token } : {}) }
  const url = raw.startsWith("http://")
    ? `ws://${raw.slice("http://".length)}`
    : raw.startsWith("https://")
      ? `wss://${raw.slice("https://".length)}`
      : raw
  return { url, ...(token ? { token } : {}) }
}

/** Back-compat: the Unix socket path for an agent (used by tests and local deployments). */
export const socketFor = (agent: string): string => {
  const endpoint = endpointFor(agent)
  return endpoint.url.startsWith("unix:") ? endpoint.url.slice("unix:".length) : endpoint.url
}

// ---------- framing ----------

const MAX_FRAME = 160 * 1024 * 1024

const encodeFrame = (value: unknown): Uint8Array => {
  const payload = new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value))
  if (payload.byteLength === 0 || payload.byteLength > MAX_FRAME) throw new AgentError("agent message too large")
  const frame = new Uint8Array(4 + payload.byteLength)
  new DataView(frame.buffer, frame.byteOffset, 4).setUint32(0, payload.byteLength, false)
  frame.set(payload, 4)
  return frame
}

const encodeToWorker = Schema.encodeSync(Schema.fromJsonString(ToWorker))
const decodeFromWorker = Schema.decodeUnknownSync(Schema.fromJsonString(FromWorker))

/** Splits a byte stream into length-prefixed frames and queues them for reading. */
const makeFrameParser = (onError: (error: AgentError) => void) => {
  const queue = Effect.runSync(Queue.unbounded<Uint8Array, AgentError | Cause.Done>())
  let buffer: Buffer = Buffer.alloc(0)
  let closed = false
  const fail = (error: AgentError) => {
    if (closed) return
    closed = true
    Queue.failCauseUnsafe(queue, Cause.fail(error))
  }
  const push = (chunk: Uint8Array) => {
    if (closed) return
    buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk])
    while (buffer.length >= 4) {
      const length = buffer.readUInt32BE(0)
      if (length === 0 || length > MAX_FRAME) {
        fail(new AgentError(`invalid agent frame length ${length}`))
        return
      }
      if (buffer.length < 4 + length) return
      const frame = new Uint8Array(buffer.subarray(4, 4 + length))
      buffer = buffer.subarray(4 + length)
      Queue.offerUnsafe(queue, frame)
    }
  }
  const end = (error?: AgentError) => {
    if (closed) return
    closed = true
    if (error) Queue.failCauseUnsafe(queue, Cause.fail(error))
    else Queue.endUnsafe(queue)
  }
  return { push, fail, end, next: Queue.take(queue), onError }
}

interface Transport {
  readonly write: (bytes: Uint8Array) => void
  readonly next: Effect.Effect<Uint8Array, AgentError>
  readonly close: () => void
}

const openUnix = (path: string) =>
  Effect.callback<Transport, AgentError>((resume) => {
    const conn = net.createConnection(path)
    const onError = (error: Error) => {
      conn.off("connect", onConnect)
      resume(Effect.fail(new AgentError(`agent socket ${path}: ${error.message}`)))
    }
    const onConnect = () => {
      conn.off("error", onError)
      const parser = makeFrameParser(() => {})
      conn.on("data", (chunk: Buffer) => parser.push(chunk))
      conn.once("error", (error: Error) => parser.fail(new AgentError(`agent socket ${path}: ${error.message}`)))
      conn.once("close", () => parser.end(new AgentError("agent socket closed")))
      const transport: Transport = {
        write: (bytes) => {
          if (!conn.destroyed) conn.write(bytes)
        },
        next: parser.next.pipe(
          Effect.mapError((error) => (error instanceof AgentError ? error : new AgentError(String(error)))),
        ),
        close: () => conn.destroy(),
      }
      resume(Effect.succeed(transport))
    }
    conn.once("error", onError)
    conn.once("connect", onConnect)
    return Effect.sync(() => conn.destroy())
  })

const openWebSocket = (url: string, token: string | undefined) =>
  Effect.callback<Transport, AgentError>((resume) => {
    let target = url
    if (token) {
      const parsed = new URL(url)
      parsed.searchParams.set("token", token)
      target = parsed.toString()
    }
    let socket: WebSocket
    try {
      socket = new WebSocket(target)
    } catch (error) {
      resume(Effect.fail(new AgentError(`agent websocket ${url}: ${String(error)}`)))
      return
    }
    socket.binaryType = "arraybuffer"
    let opened = false
    const parser = makeFrameParser(() => {})
    const onOpen = () => {
      opened = true
      resume(
        Effect.succeed({
          write: (bytes) => {
            if (socket.readyState === WebSocket.OPEN) socket.send(bytes)
          },
          next: parser.next.pipe(
            Effect.mapError((error) => (error instanceof AgentError ? error : new AgentError(String(error)))),
          ),
          close: () => {
            try {
              socket.close()
            } catch {}
          },
        } satisfies Transport),
      )
    }
    const onMessage = (event: MessageEvent) => {
      const data = event.data
      if (data instanceof ArrayBuffer) parser.push(new Uint8Array(data))
      else if (ArrayBuffer.isView(data)) parser.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    }
    const onError = () => {
      const error = new AgentError(`agent websocket ${url}: connection failed`)
      if (!opened) resume(Effect.fail(error))
      else parser.fail(error)
    }
    const onClose = () => {
      const error = new AgentError("agent websocket closed")
      if (!opened) resume(Effect.fail(error))
      else parser.end(error)
    }
    socket.addEventListener("open", onOpen)
    socket.addEventListener("message", onMessage)
    socket.addEventListener("error", onError)
    socket.addEventListener("close", onClose)
    return Effect.sync(() => {
      try {
        socket.close()
      } catch {}
    })
  })

const openTransport = (endpoint: AgentEndpoint): Effect.Effect<Transport, AgentError> =>
  endpoint.url.startsWith("unix:")
    ? openUnix(endpoint.url.slice("unix:".length))
    : openWebSocket(endpoint.url, endpoint.token)

export interface AgentHello {
  readonly home: string
  readonly os: string
  readonly arch: string
  readonly shell?: string
  readonly version?: string
  readonly hello: Hello
}

const readHello = (transport: Transport): Effect.Effect<AgentHello, AgentError> =>
  transport.next.pipe(
    Effect.flatMap((frame) => {
      const parsed = Link.parseHello(frame)
      if (parsed._tag !== "Accepted")
        return Effect.fail(new AgentError(`agent refused handshake: ${JSON.stringify(parsed.reason)}`))
      return Effect.succeed({
        home: parsed.hello.home,
        os: parsed.hello.os,
        arch: parsed.hello.arch,
        ...(parsed.hello.shell === undefined ? {} : { shell: parsed.hello.shell }),
        ...(parsed.hello.version === undefined ? {} : { version: parsed.hello.version }),
        hello: parsed.hello,
      })
    }),
  )

const helloTimeout = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.timeout("10 seconds"),
    Effect.mapError((error) => (error instanceof AgentError ? error : new AgentError(`agent hello failed: ${String(error)}`))),
  )

/** Connect to an agent endpoint, read its hello, and disconnect. Used to validate and resolve its home. */
export const hello = (endpoint: string | AgentEndpoint): Effect.Effect<AgentHello, AgentError> =>
  Effect.gen(function* () {
    const resolved: AgentEndpoint =
      typeof endpoint === "string" ? { url: endpoint.startsWith("/") ? `unix:${endpoint}` : endpoint } : endpoint
    const transport = yield* openTransport(resolved)
    return yield* helloTimeout(readHello(transport)).pipe(
      Effect.ensuring(Effect.sync(() => transport.close())),
    )
  })

/**
 * Connect to an agent and return an Environment.Driver that speaks the worker
 * wire protocol. The connection lives as long as the scope.
 */
export const connect = (
  workspaceID: string,
  endpoint: string | AgentEndpoint,
): Effect.Effect<EnvironmentDriver.Driver, AgentError, Scope.Scope> =>
  Effect.gen(function* () {
    const id = workspaceID as Parameters<typeof WorkerClient.fromConnection>[0]
    const resolved: AgentEndpoint =
      typeof endpoint === "string" ? { url: endpoint.startsWith("/") ? `unix:${endpoint}` : endpoint } : endpoint
    const transport = yield* openTransport(resolved)
    yield* Effect.addFinalizer(() => Effect.sync(() => transport.close()))
    const agent = yield* helloTimeout(readHello(transport))
    const decoder = new TextDecoder()
    const readMessage = transport.next.pipe(
      Effect.flatMap((frame) =>
        Effect.try({
          try: () => decodeFromWorker(decoder.decode(frame)),
          catch: (error) => new AgentError(`invalid agent message: ${String(error)}`),
        }),
      ),
      Effect.mapError((error) => (error instanceof AgentError ? error : new AgentError(String(error)))),
      Effect.filterOrFail(
        (message) => message.type !== "hello",
        () => new AgentError("agent sent a second hello"),
      ),
      Effect.map((message) => message as Exclude<typeof message, { readonly type: "hello" }>),
    )
    // A decode/transport error ends the message stream; the machine treats that as a lost link.
    const messages = Stream.fromEffectRepeat(readMessage).pipe(Stream.catchCause(() => Stream.empty))
    const connection: Machine.Connection = {
      hello: agent.hello,
      send: (message) => {
        try {
          transport.write(encodeFrame(encodeToWorker(message)))
        } catch {
          // The transport is gone; the reader's close event ends the connection.
        }
      },
      messages,
    }
    return yield* WorkerClient.fromConnection(id, connection)
  })
