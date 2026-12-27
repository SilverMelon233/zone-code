export * as Agent from "./client.js"

import { Cause, Effect, Queue, Schema, Stream } from "effect"
import type { Scope } from "effect"
import net from "node:net"
import type { EnvironmentDriver } from "../environment/driver.js"
import { Machine } from "../machine/index.js"
import { Link } from "../machine/link.js"
import { FromWorker, Hello, ToWorker } from "../machine/wire.js"
import { WorkerClient } from "../machine/worker-client.js"

/**
 * Zone agent client.
 *
 * A zone agent speaks the worker wire protocol (machine/wire.ts, wire-v3 JSON
 * messages) framed as 4-byte big-endian length + UTF-8 JSON over a Unix
 * socket. The same agent runs inside a zone managed by zone-daemon
 * (`zone-daemon __agent`) and standalone on any Linux machine
 * (`zone-daemon agent`), so zonecode only needs the socket path — it has no
 * dependency on zone-daemon.
 */

/** Workspace IDs keep the `wrk_zone_<agent>` convention. */
export const agentIDPrefix = "wrk_zone_"

export const defaultAgentDir = process.env.ZONECODE_AGENT_DIR || "/root/zones/agents"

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

/** Parsed `ZONECODE_AGENTS` entries (`name=/path/to.sock,name2=/other.sock`). */
const configuredAgents = (): Record<string, string> => {
  const raw = process.env.ZONECODE_AGENTS
  if (!raw) return {}
  const out: Record<string, string> = {}
  for (const entry of raw.split(",")) {
    const idx = entry.indexOf("=")
    if (idx <= 0) continue
    const name = entry.slice(0, idx).trim()
    const socket = entry.slice(idx + 1).trim()
    if (name && socket) out[name] = socket
  }
  return out
}

/** Resolve an agent name to its Unix socket path. */
export const socketFor = (agent: string): string => {
  const configured = configuredAgents()
  return configured[agent] ?? `${defaultAgentDir}/${agent}.sock`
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

const openSocket = (socket: string) =>
  Effect.callback<net.Socket, AgentError>((resume) => {
    const conn = net.createConnection(socket)
    const onError = (error: Error) => {
      conn.off("connect", onConnect)
      resume(Effect.fail(new AgentError(`agent socket ${socket}: ${error.message}`)))
    }
    const onConnect = () => {
      conn.off("error", onError)
      resume(Effect.succeed(conn))
    }
    conn.once("error", onError)
    conn.once("connect", onConnect)
    return Effect.sync(() => conn.destroy())
  })

interface SocketFrames {
  readonly next: Effect.Effect<Uint8Array, AgentError>
  readonly close: () => void
}

/** Splits a socket's bytes into length-prefixed frames and queues them for reading. */
const frameReader = (socket: string, conn: net.Socket) =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Uint8Array, AgentError | Cause.Done>()
    let buffer: Buffer = Buffer.alloc(0)
    let closed = false
    const fail = (error: AgentError) => {
      if (closed) return
      closed = true
      Queue.failCauseUnsafe(queue, Cause.fail(error))
    }
    const onData = (chunk: Buffer) => {
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk])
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
    const onError = (error: Error) => fail(new AgentError(`agent socket ${socket}: ${error.message}`))
    const onClose = () => {
      fail(new AgentError("agent socket closed"))
    }
    conn.on("data", onData)
    conn.once("error", onError)
    conn.once("close", onClose)
    const close = () => {
      conn.off("data", onData)
      conn.off("error", onError)
      conn.off("close", onClose)
      if (!closed) {
        closed = true
        Queue.endUnsafe(queue)
      }
      conn.destroy()
    }
    return {
      next: Queue.take(queue).pipe(
        Effect.mapError((error) => (error instanceof AgentError ? error : new AgentError(String(error)))),
      ),
      close,
    } satisfies SocketFrames
  })

export interface AgentHello {
  readonly home: string
  readonly os: string
  readonly arch: string
  readonly shell?: string
  readonly version?: string
  readonly hello: Hello
}

const readHello = (frames: SocketFrames): Effect.Effect<AgentHello, AgentError> =>
  frames.next.pipe(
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

/** Connect to an agent socket, read its hello, and disconnect. Used to validate and resolve its home. */
export const hello = (socket: string): Effect.Effect<AgentHello, AgentError> =>
  Effect.gen(function* () {
    const conn = yield* openSocket(socket)
    return yield* Effect.gen(function* () {
      const frames = yield* frameReader(socket, conn)
      return yield* readHello(frames).pipe(
        Effect.timeout("10 seconds"),
        Effect.mapError((error) =>
          error instanceof AgentError ? error : new AgentError(`agent hello timed out: ${String(error)}`),
        ),
      )
    }).pipe(Effect.ensuring(Effect.sync(() => conn.destroy())))
  })

/**
 * Connect to an agent and return an Environment.Driver that speaks the worker
 * wire protocol over the socket. The connection lives as long as the scope.
 */
export const connect = (
  workspaceID: string,
  socket: string,
): Effect.Effect<EnvironmentDriver.Driver, AgentError, Scope.Scope> =>
  Effect.gen(function* () {
    const id = workspaceID as Parameters<typeof WorkerClient.fromConnection>[0]
    const conn = yield* openSocket(socket)
    const frames = yield* frameReader(socket, conn)
    const closing = Effect.sync(() => {
      frames.close()
    })
    yield* Effect.addFinalizer(() => closing)
    const agent = yield* readHello(frames).pipe(
      Effect.timeout("10 seconds"),
      Effect.mapError((error) =>
        error instanceof AgentError ? error : new AgentError(`agent hello timed out: ${String(error)}`),
      ),
    )
    const decoder = new TextDecoder()
    const readMessage = frames.next.pipe(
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
        if (conn.destroyed) return
        try {
          conn.write(encodeFrame(encodeToWorker(message)))
        } catch {
          // The socket is gone; the reader's close event ends the connection.
        }
      },
      messages,
    }
    return yield* WorkerClient.fromConnection(id, connection)
  })
