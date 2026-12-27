export * as Zone from "./client.js"

import { Effect, PlatformError, Queue, Deferred, Stream, Sink, Cause, Duration } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import net from "node:net"
import type { FileInfo, DirEntry, FilesImpl } from "../environment/files.js"
import { Failed, NotFound, WrongKind } from "../environment/files.js"

/** Default control socket of zone-daemon (root-only). */
export const defaultSocket = process.env.ZONECODE_ZONE_SOCKET || "/root/zones/run/zone.sock"

export const zoneIDPrefix = "wrk_zone_"

export class ZoneError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ZoneError"
  }
}

export const zoneOfWorkspace = (workspaceID: string): string | undefined => {
  if (!workspaceID.startsWith(zoneIDPrefix)) return undefined
  const name = workspaceID.slice(zoneIDPrefix.length)
  return name.length > 0 ? name : undefined
}

export const workspaceOfZone = (zone: string): string => `${zoneIDPrefix}${zone}`

export interface ZoneInfo {
  readonly name: string
  readonly id: number
  readonly ip: string
  readonly home: string
  readonly memoryMax: number
  readonly cpuMax: number
  readonly pidsMax: number
}

const connectSocket = (socket: string) =>
  Effect.callback<net.Socket, ZoneError>((resume) => {
    const conn = net.createConnection(socket)
    const onError = (error: Error) => {
      conn.off("connect", onConnect)
      resume(Effect.fail(new ZoneError(`zone socket ${socket}: ${error.message}`)))
    }
    const onConnect = () => {
      conn.off("error", onError)
      resume(Effect.succeed(conn))
    }
    conn.once("error", onError)
    conn.once("connect", onConnect)
    return Effect.sync(() => conn.destroy())
  })

type Json = Record<string, unknown>

const readLine = (conn: net.Socket, buffer: { data: string }) =>
  Effect.callback<string, ZoneError>((resume) => {
    const take = (): string | undefined => {
      const idx = buffer.data.indexOf("\n")
      if (idx === -1) return undefined
      const line = buffer.data.slice(0, idx)
      buffer.data = buffer.data.slice(idx + 1)
      return line
    }
    const existing = take()
    if (existing !== undefined) {
      resume(Effect.succeed(existing))
      return
    }
    const onData = (chunk: Buffer) => {
      buffer.data += chunk.toString("utf8")
      const line = take()
      if (line === undefined) return
      cleanup()
      resume(Effect.succeed(line))
    }
    const onError = (error: Error) => {
      cleanup()
      resume(Effect.fail(new ZoneError(`zone socket read: ${error.message}`)))
    }
    const onClose = () => {
      cleanup()
      resume(Effect.fail(new ZoneError("zone socket closed")))
    }
    const cleanup = () => {
      conn.off("data", onData)
      conn.off("error", onError)
      conn.off("close", onClose)
    }
    conn.on("data", onData)
    conn.once("error", onError)
    conn.once("close", onClose)
    return Effect.sync(cleanup)
  })

/** One JSON request/response over the control socket. */
export const request = (payload: Json, socket = defaultSocket) =>
  Effect.gen(function* () {
    const conn = yield* connectSocket(socket)
    return yield* Effect.gen(function* () {
      const buffer = { data: "" }
      yield* Effect.callback<void, ZoneError>((resume) => {
        conn.write(JSON.stringify(payload) + "\n", (error) =>
          error ? resume(Effect.fail(new ZoneError(error.message))) : resume(Effect.void),
        )
      })
      const line = yield* readLine(conn, buffer)
      const parsed = yield* Effect.try({
        try: () => JSON.parse(line) as Json,
        catch: (cause) => new ZoneError(`invalid zone response: ${String(cause)}`),
      })
      if (parsed.ok !== true) return yield* Effect.fail(new ZoneError(String(parsed.error ?? "zone daemon error")))
      return parsed
    }).pipe(Effect.ensuring(Effect.sync(() => conn.destroy())))
  })

export const info = (zone: string, socket = defaultSocket) =>
  request({ op: "zone_info", zone }, socket).pipe(
    Effect.map(
      (r): ZoneInfo => ({
        name: String(r.zone ?? zone),
        id: Number(r.id ?? 0),
        ip: String(r.ip ?? ""),
        home: String(r.home ?? `/home/${zone}`),
        memoryMax: Number(r.memory_max ?? 0),
        cpuMax: Number(r.cpu_max ?? 0),
        pidsMax: Number(r.pids_max ?? 0),
      }),
    ),
  )

// ---------- fs ----------

type FsResult = Json

const fsCall = (zone: string, payload: Json, socket = defaultSocket) =>
  request({ op: "fs", zone, ...payload }, socket)

const asFsError = (path: string, r: Json): NotFound | WrongKind | Failed => {
  const code = String(r.err_code ?? "")
  const message = String(r.error ?? "zone fs error")
  if (code === "notfound") return new NotFound({ path })
  if (code === "wrongkind") return new WrongKind({ path, actual: (String(r.actual ?? "other") as FileInfo["type"]) ?? "other" })
  return new Failed({ path, cause: new Error(message) })
}

/** Native Files implementation backed by the zone's in-zone fs helper. */
export const files = (zone: string, socket = defaultSocket): FilesImpl => {
  const run = (path: string, payload: Json): Effect.Effect<FsResult, NotFound | WrongKind | Failed> =>
    fsCall(zone, { path, ...payload }, socket).pipe(
      Effect.mapError((error) => new Failed({ path, cause: error })),
      Effect.mapError((error) => (error instanceof Failed ? error : new Failed({ path, cause: error }))),
    )
  // The daemon returns ok:false with err_code; `request` turns ok:false into ZoneError, which loses
  // the err_code. Use a raw request variant for fs so classification survives.
  const raw = (path: string, payload: Json): Effect.Effect<FsResult, NotFound | WrongKind | Failed> =>
    Effect.gen(function* () {
      const conn = yield* connectSocket(socket).pipe(
        Effect.mapError((error) => new Failed({ path, cause: error })),
      )
      return yield* Effect.gen(function* () {
        const buffer = { data: "" }
        const op = String(payload.op ?? "")
        const { op: _op, ...rest } = payload
        const request = { op: "fs", fs_op: op, zone, path, ...rest }
        yield* Effect.callback<void, Failed>((resume) => {
          conn.write(JSON.stringify(request) + "\n", (error) =>
            error ? resume(Effect.fail(new Failed({ path, cause: error }))) : resume(Effect.void),
          )
        })
        const line = yield* readLine(conn, buffer).pipe(
          Effect.mapError((error) => new Failed({ path, cause: error })),
        )
        const parsed = yield* Effect.try({
          try: () => JSON.parse(line) as Json,
          catch: (cause) => new Failed({ path, cause }),
        })
        if (parsed.ok !== true) return yield* Effect.fail(asFsError(path, parsed))
        return parsed
      }).pipe(Effect.ensuring(Effect.sync(() => conn.destroy())))
    })
  const decode = (value: unknown): Uint8Array => {
    if (typeof value !== "string") return new Uint8Array(0)
    return new Uint8Array(Buffer.from(value, "base64"))
  }
  const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")
  const infoOf = (r: FsResult): FileInfo => {
    const i = (r.info ?? {}) as Json
    return {
      type: (i.type as FileInfo["type"]) ?? "other",
      size: Number(i.size ?? 0),
      mtimeMs: Number(i.mtime_ms ?? 0),
    }
  }
  const noWrongKind = <A>(path: string, eff: Effect.Effect<A, NotFound | WrongKind | Failed>): Effect.Effect<A, NotFound | Failed> =>
    eff.pipe(
      Effect.catchTag("Environment.WrongKind", (error) =>
        Effect.fail(new Failed({ path, cause: new Error(`expected a different file type: ${error.actual}`) })),
      ),
    )
  const onlyFailed = <A>(path: string, eff: Effect.Effect<A, NotFound | WrongKind | Failed>): Effect.Effect<A, Failed> =>
    eff.pipe(
      Effect.catchTag("Environment.NotFound", (error) => Effect.fail(new Failed({ path, cause: error }))),
      Effect.catchTag("Environment.WrongKind", (error) =>
        Effect.fail(new Failed({ path, cause: new Error(`expected a different file type: ${error.actual}`) })),
      ),
    )
  void run
  return {
    read: (path, range) =>
      raw(path, range === undefined ? { op: "read" } : { op: "read", range: true, offset: range.offset, length: range.length }).pipe(
        Effect.map((r) => ({ info: infoOf(r), bytes: decode(r.data) })),
      ),
    write: (path, bytes) => onlyFailed(path, raw(path, { op: "write", data: encode(bytes) })).pipe(Effect.asVoid),
    stat: (path) => noWrongKind(path, raw(path, { op: "stat", follow: false })).pipe(Effect.map(infoOf)),
    list: (path) =>
      raw(path, { op: "list" }).pipe(
        Effect.map((r) =>
          ((r.entries ?? []) as Json[]).map(
            (e): DirEntry => ({
              name: String(e.name ?? ""),
              type: (e.type as DirEntry["type"]) ?? "other",
            }),
          ),
        ),
      ),
    remove: (path) => onlyFailed(path, raw(path, { op: "remove" })).pipe(Effect.asVoid),
    move: (from, to) => noWrongKind(from, raw(from, { op: "move", dest: to })).pipe(Effect.asVoid),
    mkdir: (path) => onlyFailed(path, raw(path, { op: "mkdir" })).pipe(Effect.asVoid),
    append: (path, bytes) => onlyFailed(path, raw(path, { op: "append", data: encode(bytes) })).pipe(Effect.asVoid),
  }
}

// ---------- spawn ----------

const platform = (method: string, description: string, cause?: unknown) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module: "Zone",
    method,
    description,
    ...(cause === undefined ? {} : { cause }),
  })

const envRecord = (options: ChildProcess.CommandOptions): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) continue
    if (typeof value === "string") out[key] = value
    else if (typeof value === "object" && value !== null && "toString" in value) out[key] = String(value)
  }
  return out
}

const signalName = (signal: NodeJS.Signals | string | undefined) => (signal ?? "SIGTERM").toUpperCase()

class KilledBySignal extends Error {
  readonly signal: NodeJS.Signals
  constructor(signal: string) {
    super(`Process interrupted due to receipt of signal: '${signal}'`)
    this.signal = signal as NodeJS.Signals
  }
}

/**
 * ChildProcessSpawner backed by zone-daemon's streaming `spawn` op. Every
 * process runs inside the zone (uid + netns + Landlock + cgroup); the daemon
 * only passes whitelisted env overrides.
 */
export const spawner = (zone: string, socket = defaultSocket) =>
  ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") return yield* Effect.fail(platform("spawn", "piped commands are not supported in zones"))
      const options = command.options
      const cwd = options.cwd
      if (!cwd) return yield* Effect.fail(platform("spawn", "a command needs a working directory"))

      return yield* Effect.acquireRelease(
        Effect.gen(function* () {
          const conn = yield* connectSocket(socket).pipe(Effect.mapError((error) => platform("spawn", error.message, error)))
          const payload = {
            op: "spawn",
            zone,
            cwd,
            cmd: [command.command, ...command.args.map((arg) => (typeof arg === "string" ? arg : String(arg)))],
            env: envRecord(options),
          }
          const write = (data: string) =>
            Effect.callback<void, PlatformError.PlatformError>((resume) => {
              if (conn.destroyed) return resume(Effect.void)
              conn.write(data, (error) => (error ? resume(Effect.fail(platform("spawn", error.message, error))) : resume(Effect.void)))
            })
          yield* write(JSON.stringify(payload) + "\n")

          const queues = yield* Effect.all({
            stdout: Queue.unbounded<Uint8Array, PlatformError.PlatformError | Cause.Done>(),
            stderr: Queue.unbounded<Uint8Array, PlatformError.PlatformError | Cause.Done>(),
            all: Queue.unbounded<Uint8Array, PlatformError.PlatformError | Cause.Done>(),
          })
          const started = Deferred.makeUnsafe<number, PlatformError.PlatformError>()
          const exited = Deferred.makeUnsafe<ChildProcessSpawner.ExitCode, PlatformError.PlatformError>()
          let buffer = ""
          let ended = false
          let selected: "separate" | "merged" | undefined
          const endQueues = () => {
            if (ended) return
            ended = true
            Queue.endUnsafe(queues.stdout)
            Queue.endUnsafe(queues.stderr)
            Queue.endUnsafe(queues.all)
          }
          const failAll = (error: PlatformError.PlatformError) => {
            Queue.failCauseUnsafe(queues.stdout, Cause.fail(error))
            Queue.failCauseUnsafe(queues.stderr, Cause.fail(error))
            Queue.failCauseUnsafe(queues.all, Cause.fail(error))
            if (!Deferred.isDoneUnsafe(started)) Deferred.doneUnsafe(started, Effect.fail(error))
            if (!Deferred.isDoneUnsafe(exited)) Deferred.doneUnsafe(exited, Effect.fail(error))
          }
          conn.on("data", (chunk: Buffer) => {
            buffer += chunk.toString("utf8")
            let idx: number
            while ((idx = buffer.indexOf("\n")) !== -1) {
              const line = buffer.slice(0, idx)
              buffer = buffer.slice(idx + 1)
              if (!line.trim()) continue
              let frame: Json
              try {
                frame = JSON.parse(line) as Json
              } catch {
                continue
              }
              const event = String(frame.event ?? "")
              if (event === "started") {
                if (!Deferred.isDoneUnsafe(started)) Deferred.doneUnsafe(started, Effect.succeed(Number(frame.pid ?? 0)))
              } else if (event === "stdout" || event === "stderr") {
                const bytes = new Uint8Array(Buffer.from(String(frame.data ?? ""), "base64"))
                Queue.offerUnsafe(event === "stdout" ? queues.stdout : queues.stderr, bytes)
                Queue.offerUnsafe(queues.all, bytes)
              } else if (event === "exit") {
                const code = frame.code === undefined || frame.code === null ? null : Number(frame.code)
                const signal = frame.signal === undefined || frame.signal === "" ? undefined : String(frame.signal)
                endQueues()
                if (code === null) {
                  if (!Deferred.isDoneUnsafe(exited))
                    Deferred.doneUnsafe(exited, Effect.fail(platform("exitCode", `process killed by signal ${signal ?? "unknown"}`, new KilledBySignal(signal ?? "SIGTERM"))))
                } else if (!Deferred.isDoneUnsafe(exited)) {
                  Deferred.doneUnsafe(exited, Effect.succeed(ChildProcessSpawner.ExitCode(code)))
                }
              } else if (event === "error") {
                failAll(platform("spawn", String(frame.error ?? "zone spawn failed")))
              }
            }
          })
          conn.on("error", (error: Error) => failAll(platform("spawn", error.message, error)))
          conn.on("close", () => {
            endQueues()
            if (!Deferred.isDoneUnsafe(started)) Deferred.doneUnsafe(started, Effect.fail(platform("spawn", "zone spawn connection closed")))
            if (!Deferred.isDoneUnsafe(exited)) Deferred.doneUnsafe(exited, Effect.fail(platform("spawn", "zone spawn connection closed")))
          })

          const frame = (value: Json) => write(JSON.stringify(value) + "\n")
          const stdin = Sink.forEach((bytes: Uint8Array) =>
            frame({ op: "stdin", data: Buffer.from(bytes).toString("base64") }),
          ).pipe(Sink.mapEffect(() => frame({ op: "stdin_eof" })))

          const output = (view: "stdout" | "stderr" | "all") =>
            Stream.suspend(() => {
              if (selected === undefined) {
                selected = view === "all" ? "merged" : "separate"
                if (selected === "merged") {
                  Queue.shutdownUnsafe(queues.stdout)
                  Queue.shutdownUnsafe(queues.stderr)
                } else {
                  Queue.shutdownUnsafe(queues.all)
                }
              }
              if ((selected === "merged") !== (view === "all"))
                return Stream.fail(platform("output", "read either all, or stdout and stderr, not both"))
              return Stream.fromQueue(queues[view])
            })

          const stop = (killOptions?: ChildProcess.KillOptions) =>
            Effect.gen(function* () {
              yield* frame({ op: "signal", sig: signalName(killOptions?.killSignal) }).pipe(Effect.ignore)
              const done = Deferred.await(exited).pipe(Effect.ignore)
              if (killOptions?.forceKillAfter === undefined) {
                yield* done
                return
              }
              const result = yield* Effect.timeoutOption(done, killOptions.forceKillAfter)
              if (result._tag === "None") {
                yield* frame({ op: "signal", sig: "SIGKILL" }).pipe(Effect.ignore)
                yield* done
              }
            }).pipe(Effect.asVoid)

          const pid = yield* Deferred.await(started)
          return {
            handle: ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(pid),
              exitCode: Deferred.await(exited),
              isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
              kill: stop,
              stdin,
              stdout: output("stdout"),
              stderr: output("stderr"),
              all: output("all"),
              getInputFd: () => Sink.fail(platform("spawn", "extra file descriptors are not supported in zones")),
              getOutputFd: () => Stream.fail(platform("spawn", "extra file descriptors are not supported in zones")),
              unref: Effect.succeed(Effect.void),
            }),
            conn,
          }
        }),
        (resource) =>
          Effect.sync(() => {
            resource.conn.destroy()
          }),
      ).pipe(Effect.map((resource) => resource.handle))
    }),
  )

export interface SpawnedFile {
  readonly spawnId: string
  readonly pid: number
  readonly exit: Effect.Effect<
    { code: number | null; signal?: string; outputError?: string },
    PlatformError.PlatformError
  >
  readonly kill: (options?: ChildProcess.KillOptions) => Effect.Effect<void, PlatformError.PlatformError>
}

/** Run a command in the zone with merged output redirected to outputFile. */
export const spawnToFile = (
  zone: string,
  input: {
    command: string
    args: readonly string[]
    cwd: string
    env: Record<string, string>
    outputFile: string
    forceKillAfter?: Duration.Input
  },
  socket = defaultSocket,
): Effect.Effect<SpawnedFile, PlatformError.PlatformError> =>
  request(
    {
      op: "spawn_to_file",
      zone,
      cwd: input.cwd,
      cmd: [input.command, ...input.args],
      env: input.env,
      output_file: input.outputFile,
    },
    socket,
  ).pipe(
    Effect.mapError((error) => platform("spawnToFile", error.message, error)),
    Effect.map((r) => {
      const spawnId = String(r.spawn_id ?? "")
      const pid = Number(r.pid ?? 0)
      const signal = (name: string) =>
        request({ op: "signal", zone, spawn_id: spawnId, signal: name }, socket).pipe(
          Effect.mapError((error) => platform("kill", error.message, error)),
          Effect.asVoid,
        )
      return {
        spawnId,
        pid,
        exit: request({ op: "wait", zone, spawn_id: spawnId }, socket).pipe(
          Effect.mapError((error) => platform("exitCode", error.message, error)),
          Effect.map((w) => ({
            code: w.signal_out ? null : Number(w.code ?? w.rc ?? 0),
            ...(w.signal_out ? { signal: String(w.signal_out) } : {}),
            ...(w.output_error ? { outputError: String(w.output_error) } : {}),
          })),
        ),
        kill: (options?: ChildProcess.KillOptions) =>
          Effect.gen(function* () {
            yield* signal(signalName(options?.killSignal))
            if (options?.forceKillAfter === undefined) return
            yield* Effect.sleep(options.forceKillAfter).pipe(Effect.andThen(signal("SIGKILL")), Effect.ignore)
          }).pipe(Effect.asVoid),
      }
    }),
  )
