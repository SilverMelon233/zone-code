export * as ZoneDaemon from "./client.js"

import { Cause, Deferred, Duration, Effect, PlatformError, Queue, Sink, Stream } from "effect"
import type { Scope } from "effect"
import os from "node:os"
import path from "node:path"
import { readFileSync } from "node:fs"
import { parse as parseJsonc } from "jsonc-parser"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { FileInfo, DirEntry, FilesImpl } from "../environment/files.js"
import { Failed, NotFound, WrongKind } from "../environment/files.js"
import type { Driver, SpawnToFileInput } from "../environment/driver.js"

/**
 * zone-daemon HTTP client.
 *
 * zone-daemon is the single server for every zone: it starts zone processes
 * under `__zone-exec` (netns + uid + Landlock + cgroup), records start / kill /
 * exit events in a per-zone log, streams process output, and serves file
 * operations. zonecode only needs the daemon's URL and bearer token, read from
 * `~/.config/zonecode/zonecode.jsonc`:
 *
 *   {
 *     "zone_daemon": {
 *       "url": "http://10.200.0.1:8080",   // or http://zone-daemon.sandbox.svc:8080
 *       "token": "..."
 *     }
 *   }
 */

/** Workspace IDs keep the `wrk_zone_<zone>` convention. */
export const zoneIDPrefix = "wrk_zone_"
export const ZONE_WORKSPACE_PREFIX = "zone:"

export class ZoneError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ZoneError"
  }
}

export const zoneOfWorkspace = (workspaceID: string): string | undefined => {
  const prefix = workspaceID.startsWith(ZONE_WORKSPACE_PREFIX) ? ZONE_WORKSPACE_PREFIX : zoneIDPrefix
  if (!workspaceID.startsWith(prefix)) return undefined
  const name = workspaceID.slice(prefix.length)
  return name.length > 0 ? name : undefined
}

export const workspaceOfZone = (zone: string): string => `${ZONE_WORKSPACE_PREFIX}${zone}`

/** Zone name from a stored workspace id, accepting both the current `zone:<name>` and legacy `wrk_zone_<name>` forms. */
export const zoneNameOfWorkspace = (workspaceID: string | null | undefined): string => {
  if (!workspaceID) return ""
  return zoneOfWorkspace(workspaceID) ?? workspaceID
}

export interface ZoneDaemonConfig {
  readonly url?: string
  readonly token?: string
}

export interface ZoneInfo {
  readonly name: string
  readonly id: number
  readonly ip: string
  readonly home: string
  readonly memoryMax: number
  readonly cpuMax: number
  readonly pidsMax: number
}

/** `~/.config/zonecode/zonecode.jsonc` (falls back to `.json`). */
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

/** Reads `zone_daemon` from the global `zonecode.jsonc`; never reads environment variables. */
export const readZoneDaemonConfig = (home?: string): ZoneDaemonConfig => {
  try {
    const parsed = parseJsonc(readFileSync(globalConfigPath(home), "utf8"), [], { allowTrailingComma: true }) as
      | Record<string, unknown>
      | undefined
    const section = parsed?.zone_daemon
    if (!section || typeof section !== "object" || Array.isArray(section)) return {}
    const raw = section as Record<string, unknown>
    return {
      ...(typeof raw.url === "string" && raw.url.length > 0 ? { url: raw.url } : {}),
      ...(typeof raw.token === "string" && raw.token.length > 0 ? { token: raw.token } : {}),
    }
  } catch {
    return {}
  }
}

export const DEFAULT_DAEMON_URL = "http://10.200.0.1:8080"

export interface Connection {
  readonly url: string
  readonly token?: string
}

export const connectionFor = (config: ZoneDaemonConfig = readZoneDaemonConfig()): Connection => ({
  url: (config.url ?? DEFAULT_DAEMON_URL).replace(/\/+$/, ""),
  ...(config.token ? { token: config.token } : {}),
})

const headers = (conn: Connection, extra?: Record<string, string>): Record<string, string> => ({
  ...(conn.token ? { Authorization: `Bearer ${conn.token}` } : {}),
  ...extra,
})

const asZoneError = (error: unknown): ZoneError => (error instanceof ZoneError ? error : new ZoneError(String(error)))

const requestJson = <A>(
  conn: Connection,
  method: string,
  pathname: string,
  body?: unknown,
  timeoutMs = 30_000,
): Effect.Effect<A, ZoneError> =>
  Effect.tryPromise({
    try: async (signal) => {
      const controller = new AbortController()
      const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined
      signal.addEventListener("abort", () => controller.abort())
      try {
        const res = await fetch(`${conn.url}${pathname}`, {
          method,
          headers: headers(conn, body === undefined ? {} : { "Content-Type": "application/json" }),
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        })
        const text = await res.text()
        let parsed: any
        try {
          parsed = text ? JSON.parse(text) : {}
        } catch {
          throw new ZoneError(`zone-daemon ${method} ${pathname}: invalid JSON (${res.status}): ${text.slice(0, 200)}`)
        }
        if (!res.ok || parsed?.ok === false)
          throw new ZoneError(parsed?.error ?? `zone-daemon ${method} ${pathname}: HTTP ${res.status}`)
        return parsed as A
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    },
    catch: asZoneError,
  })

// ---------- info ----------

export const info = (zone: string, conn: Connection = connectionFor()): Effect.Effect<ZoneInfo, ZoneError> =>
  requestJson<any>(conn, "GET", `/v1/zones/${encodeURIComponent(zone)}`).pipe(
    Effect.map(
      (r): ZoneInfo => ({
        name: String(r.name ?? zone),
        id: Number(r.id ?? 0),
        ip: String(r.ip ?? ""),
        home: String(r.home ?? `/home/${zone}`),
        memoryMax: Number(r.memoryMax ?? 0),
        cpuMax: Number(r.cpuMax ?? 0),
        pidsMax: Number(r.pidsMax ?? 0),
      }),
    ),
  )

export interface ZoneLimits {
  /** Memory limit in bytes (0 = unlimited). */
  readonly memoryMax: number
  /** CPU limit in cores (0 = unlimited). */
  readonly cpuMax: number
  /** Process/thread limit (0 = unlimited). */
  readonly pidsMax: number
}

export interface ZoneSummary extends ZoneLimits {
  readonly name: string
  readonly home: string
  readonly workspaceID: string
}

const toZoneLimits = (z: Record<string, unknown>): ZoneLimits => ({
  memoryMax: Number(z.memoryMax ?? 0),
  cpuMax: Number(z.cpuMax ?? 0),
  pidsMax: Number(z.pidsMax ?? 0),
})

const toZoneSummary = (z: Record<string, unknown>, fallbackName = "", conn?: Connection): ZoneSummary => {
  const name = String(z.name ?? fallbackName)
  return {
    name,
    home: String(z.home ?? `/home/${name}`),
    workspaceID: workspaceOfZone(name),
    ...toZoneLimits(z),
  }
}

export interface CreateZoneInput extends Partial<ZoneLimits> {
  readonly name: string
}

/** Create a new zone through zone-daemon (`POST /v1/zones`). Fails with ZoneError when the name is invalid or exists. */
export const create = (input: string | CreateZoneInput, conn: Connection = connectionFor()): Effect.Effect<ZoneSummary, ZoneError> => {
  const body = typeof input === "string" ? { name: input } : { ...input }
  return requestJson<any>(conn, "POST", "/v1/zones", body).pipe(
    Effect.map((r) => toZoneSummary((r.zone ?? {}) as Record<string, unknown>, body.name)),
  )
}

/** Update a zone's cpu/memory/pids limits at runtime (`PATCH /v1/zones/{zone}/limits`). */
export const updateLimits = (
  zone: string,
  limits: Partial<ZoneLimits>,
  conn: Connection = connectionFor(),
): Effect.Effect<ZoneSummary, ZoneError> =>
  requestJson<any>(conn, "PATCH", `/v1/zones/${encodeURIComponent(zone)}/limits`, limits).pipe(
    Effect.map((r) => toZoneSummary((r.zone ?? {}) as Record<string, unknown>, zone)),
  )

/** List the zones zone-daemon serves (used to pick the default workspace on a zone-only server). */
export const zones = (conn: Connection = connectionFor()): Effect.Effect<ReadonlyArray<ZoneSummary>, ZoneError> =>
  requestJson<any>(conn, "GET", "/v1/zones").pipe(
    Effect.map((r) => ((r.zones ?? []) as Array<Record<string, unknown>>).map((z) => toZoneSummary(z))),
  )

// ---------- fs ----------

const asFsError = (path: string, r: any): NotFound | WrongKind | Failed => {
  const code = String(r.err_code ?? "")
  const message = String(r.error ?? "zone fs error")
  if (code === "notfound") return new NotFound({ path })
  if (code === "wrongkind") return new WrongKind({ path, actual: (String(r.actual ?? "other") as FileInfo["type"]) ?? "other" })
  return new Failed({ path, cause: new Error(message) })
}

/** Native Files implementation backed by zone-daemon's `POST /v1/zones/{zone}/fs`. */
export const files = (zone: string, conn: Connection = connectionFor()): FilesImpl => {
  const call = (path: string, payload: Record<string, unknown>): Effect.Effect<any, NotFound | WrongKind | Failed> =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(`${conn.url}/v1/zones/${encodeURIComponent(zone)}/fs`, {
          method: "POST",
          headers: headers(conn, { "Content-Type": "application/json" }),
          body: JSON.stringify({ ...payload, path }),
        })
        const text = await res.text()
        if (!res.ok) throw new Error(`zone-daemon fs: HTTP ${res.status}: ${text.slice(0, 200)}`)
        return JSON.parse(text)
      },
      catch: (error) => new Failed({ path, cause: error instanceof Error ? error : new Error(String(error)) }),
    }).pipe(
      Effect.flatMap((r: any) => {
        if (r?.ok === true) return Effect.succeed(r)
        return Effect.fail(asFsError(path, r))
      }),
    )
  const decode = (value: unknown): Uint8Array => {
    if (typeof value !== "string") return new Uint8Array(0)
    return new Uint8Array(Buffer.from(value, "base64"))
  }
  const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")
  const infoOf = (r: any): FileInfo => {
    const i = (r.info ?? {}) as Record<string, unknown>
    return {
      type: (i.type as FileInfo["type"]) ?? "other",
      size: Number(i.size ?? 0),
      mtimeMs: Number(i.mtime_ms ?? 0),
    }
  }
  const onlyFailed = <A>(path: string, eff: Effect.Effect<A, NotFound | WrongKind | Failed>): Effect.Effect<A, Failed> =>
    eff.pipe(
      Effect.catchTag("Environment.NotFound", (error) => Effect.fail(new Failed({ path, cause: error }))),
      Effect.catchTag("Environment.WrongKind", (error) =>
        Effect.fail(new Failed({ path, cause: new Error(`expected a different file type: ${error.actual}`) })),
      ),
    )
  const noWrongKind = <A>(path: string, eff: Effect.Effect<A, NotFound | WrongKind | Failed>): Effect.Effect<A, NotFound | Failed> =>
    eff.pipe(
      Effect.catchTag("Environment.WrongKind", (error) =>
        Effect.fail(new Failed({ path, cause: new Error(`expected a different file type: ${error.actual}`) })),
      ),
    )
  return {
    read: (path, range) =>
      call(path, range === undefined ? { op: "read" } : { op: "read", range: true, offset: range.offset, length: range.length }).pipe(
        Effect.map((r) => ({ info: infoOf(r), bytes: decode(r.data) })),
      ),
    write: (path, bytes) => onlyFailed(path, call(path, { op: "write", data: encode(bytes) })).pipe(Effect.asVoid),
    stat: (path) => noWrongKind(path, call(path, { op: "stat", follow: false })).pipe(Effect.map(infoOf)),
    list: (path) =>
      call(path, { op: "list" }).pipe(
        Effect.map((r) =>
          ((r.entries ?? []) as Array<Record<string, unknown>>).map(
            (e): DirEntry => ({
              name: String(e.name ?? ""),
              type: (e.type as DirEntry["type"]) ?? "other",
            }),
          ),
        ),
      ),
    remove: (path) => onlyFailed(path, call(path, { op: "remove" })).pipe(Effect.asVoid),
    move: (from, to) => noWrongKind(from, call(from, { op: "move", dest: to })).pipe(Effect.asVoid),
    mkdir: (path) => onlyFailed(path, call(path, { op: "mkdir" })).pipe(Effect.asVoid),
    append: (path, bytes) => onlyFailed(path, call(path, { op: "append", data: encode(bytes) })).pipe(Effect.asVoid),
  }
}

// ---------- procs ----------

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

/** Converts an Effect Duration input to milliseconds for zone-daemon's `forceKillAfterMs`. */
const forceMs = (value: Duration.Input): number => Math.max(1, Math.round(Duration.toMillis(Duration.fromInputUnsafe(value))))

class KilledBySignal extends Error {
  readonly signal: NodeJS.Signals
  constructor(signal: string) {
    super(`Process interrupted due to receipt of signal: '${signal}'`)
    this.signal = signal as NodeJS.Signals
  }
}

interface StartResponse {
  proc: string
  pid: number
}

const startProc = (
  zone: string,
  conn: Connection,
  input: {
    argv: string[]
    cwd: string
    env: Record<string, string>
    mode?: "stream" | "file"
    outputFile?: string
    readOnly?: boolean
    stdin?: boolean
    detach?: boolean
    owner?: string
  },
): Effect.Effect<StartResponse, ZoneError> =>
  requestJson<StartResponse>(conn, "POST", `/v1/zones/${encodeURIComponent(zone)}/procs`, input, 60_000)

const signalProc = (conn: Connection, proc: string, signal: string, extra?: Record<string, unknown>) =>
  requestJson<any>(conn, "POST", `/v1/procs/${encodeURIComponent(proc)}/signal`, {
    signal,
    ...extra,
  }).pipe(Effect.asVoid)

/**
 * Wait for a process to exit. The HTTP request may be dropped by an
 * intermediary for a long-running background command, so a failed request is
 * retried while the process is still alive (checked via `GET /v1/procs/{id}`).
 */
const waitProc = (conn: Connection, proc: string): Effect.Effect<any, ZoneError> =>
  Effect.gen(function* () {
    for (;;) {
      const result = yield* Effect.result(
        requestJson<any>(conn, "GET", `/v1/procs/${encodeURIComponent(proc)}/wait`, undefined, 0),
      )
      if (result._tag === "Success") return result.success
      const status = yield* Effect.result(requestJson<any>(conn, "GET", `/v1/procs/${encodeURIComponent(proc)}`))
      if (status._tag === "Success") {
        const s = status.success
        if (s.state !== "running" && s.state !== "starting") return s
      } else if (status.failure.message.includes("not found")) {
        // The daemon forgot the process (evicted after exit or restarted).
        return yield* Effect.fail(status.failure)
      }
      yield* Effect.sleep("500 millis")
    }
  })

/**
 * ChildProcessSpawner backed by zone-daemon: `POST procs` then
 * `GET /v1/procs/{id}/output?from=0` (SSE). Output, exit code and signals all
 * come from the daemon, which owns the process.
 */
export const spawner = (
  zone: string,
  conn: Connection = connectionFor(),
  spawnOptions?: { readonly readOnly?: boolean },
) =>
  ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand")
        return yield* Effect.fail(platform("spawn", "piped commands are not supported in zones"))
      const options = command.options
      const cwd = options.cwd
      if (!cwd) return yield* Effect.fail(platform("spawn", "a command needs a working directory"))
      const input = options.stdin
      const piped = input === "pipe" || Stream.isStream(input)
      if (input !== undefined && input !== "ignore" && input !== "pipe" && !Stream.isStream(input))
        return yield* Effect.fail(platform("spawn", "stdin is not supported"))
      if (options.shell) return yield* Effect.fail(platform("spawn", "the shell option is not supported"))
      if (options.additionalFds) return yield* Effect.fail(platform("spawn", "extra file descriptors are not supported"))

      return yield* Effect.acquireRelease(
        Effect.gen(function* () {
          const started = yield* startProc(zone, conn, {
            argv: [command.command, ...command.args.map((arg) => (typeof arg === "string" ? arg : String(arg)))],
            cwd,
            env: envRecord(options),
            mode: "stream",
            ...(spawnOptions?.readOnly ? { readOnly: true } : {}),
            stdin: piped,
          }).pipe(Effect.mapError((error) => platform("spawn", error.message, error)))

          const queues = yield* Effect.all({
            stdout: Queue.unbounded<Uint8Array, PlatformError.PlatformError | Cause.Done>(),
            stderr: Queue.unbounded<Uint8Array, PlatformError.PlatformError | Cause.Done>(),
            all: Queue.unbounded<Uint8Array, PlatformError.PlatformError | Cause.Done>(),
          })
          const exited = yield* Deferred.make<{ code: number | null; signal?: string }, PlatformError.PlatformError>()
          let selected: "separate" | "merged" | undefined
          let ended = false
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
            if (!Deferred.isDoneUnsafe(exited)) Deferred.doneUnsafe(exited, Effect.fail(error))
          }

          // Read the SSE output stream until `exit`.
          const abort = new AbortController()
          yield* Effect.forkScoped(
            Effect.tryPromise({
              try: async () => {
                const res = await fetch(
                  `${conn.url}/v1/procs/${encodeURIComponent(started.proc)}/output?from=0`,
                  { headers: headers(conn, { Accept: "text/event-stream" }), signal: abort.signal },
                )
                if (!res.ok || !res.body) throw new Error(`zone-daemon output: HTTP ${res.status}`)
                const reader = res.body.getReader()
                const decoder = new TextDecoder()
                let buffer = ""
                let event = ""
                for (;;) {
                  const { value, done } = await reader.read()
                  if (done) break
                  buffer += decoder.decode(value, { stream: true })
                  let idx: number
                  while ((idx = buffer.indexOf("\n")) !== -1) {
                    let line = buffer.slice(0, idx)
                    buffer = buffer.slice(idx + 1)
                    if (line.endsWith("\r")) line = line.slice(0, -1)
                    if (line === "") {
                      event = ""
                      continue
                    }
                    if (line.startsWith(":")) continue
                    if (line.startsWith("event:")) {
                      event = line.slice(6).trim()
                      continue
                    }
                    if (!line.startsWith("data:")) continue
                    const data = line.slice(5).trim()
                    if (event === "output") {
                      const frame = JSON.parse(data) as { stream: string; data: string }
                      const bytes = new Uint8Array(Buffer.from(frame.data, "base64"))
                      if (bytes.length > 0) {
                        const key = frame.stream === "stderr" ? "stderr" : "stdout"
                        Queue.offerUnsafe(queues[key], bytes)
                        Queue.offerUnsafe(queues.all, bytes)
                      }
                    } else if (event === "exit") {
                      const frame = JSON.parse(data) as { code?: number; signal?: string }
                      endQueues()
                      if (frame.signal) {
                        if (!Deferred.isDoneUnsafe(exited))
                          Deferred.doneUnsafe(
                            exited,
                            Effect.fail(
                              platform(
                                "exitCode",
                                `process killed by signal ${frame.signal}`,
                                new KilledBySignal(frame.signal),
                              ),
                            ),
                          )
                      } else if (!Deferred.isDoneUnsafe(exited)) {
                        Deferred.doneUnsafe(exited, Effect.succeed({ code: frame.code ?? 0 }))
                      }
                      return
                    } else if (event === "reset") {
                      const frame = JSON.parse(data) as { from: number }
                      throw new Error(`zone-daemon output reset at ${frame.from}`)
                    }
                  }
                }
                // Stream ended without an exit event: the connection dropped.
                failAll(platform("spawn", "zone-daemon output stream closed"))
              },
              catch: (error) => {
                if (abort.signal.aborted) return
                failAll(platform("spawn", error instanceof Error ? error.message : String(error), error))
              },
            }),
          )

          const frame = (payload: Record<string, unknown>) =>
            requestJson<any>(conn, "POST", `/v1/procs/${encodeURIComponent(started.proc)}/stdin`, payload).pipe(
              Effect.mapError((error) => platform("stdin", error.message, error)),
            )
          const stdin = Sink.forEach((bytes: Uint8Array) =>
            frame({ data: Buffer.from(bytes).toString("base64") }),
          ).pipe(Sink.mapEffect(() => frame({ eof: true })))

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
              const sig = signalName(killOptions?.killSignal)
              const force = killOptions?.forceKillAfter
              yield* signalProc(conn, started.proc, sig, {
                ...(force === undefined ? {} : { forceKillAfterMs: forceMs(force) }),
              }).pipe(Effect.ignore)
              const done = Deferred.await(exited).pipe(Effect.ignore)
              yield* done
            }).pipe(Effect.asVoid)

          return {
            handle: ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(started.pid),
              exitCode: Deferred.await(exited).pipe(
                Effect.flatMap((exit) =>
                  exit.code === null
                    ? Effect.fail(platform("exitCode", "process killed"))
                    : Effect.succeed(ChildProcessSpawner.ExitCode(exit.code)),
                ),
              ),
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
            abort,
          }
        }),
        (resource) =>
          Effect.sync(() => {
            resource.abort.abort()
          }),
      ).pipe(Effect.map((resource) => resource.handle))
    }),
  )

export interface SpawnedFile {
  readonly pid: number
  readonly exit: Effect.Effect<{ code: number | null; signal?: string; bytes?: number; lines?: number; outputError?: string }, PlatformError.PlatformError>
  readonly kill: (options?: ChildProcess.KillOptions) => Effect.Effect<void, PlatformError.PlatformError>
}

/** Run a command in the zone with merged output redirected to outputFile (file mode). */
export const spawnToFile = (
  zone: string,
  input: SpawnToFileInput,
  conn: Connection = connectionFor(),
): Effect.Effect<SpawnedFile, PlatformError.PlatformError, Scope.Scope> =>
  Effect.gen(function* () {
    const started = yield* startProc(zone, conn, {
      argv: [input.command, ...input.args],
      cwd: input.cwd,
      env: { ...input.env },
      mode: "file",
      outputFile: input.outputFile,
      ...(input.readOnly ? { readOnly: true } : {}),
    }).pipe(Effect.mapError((error) => platform("spawnToFile", error.message, error)))
    return {
      pid: started.pid,
      exit: waitProc(conn, started.proc).pipe(
        Effect.mapError((error) => platform("exitCode", error.message, error)),
        Effect.map((w) => ({
          code: w.signal ? null : Number(w.code ?? 0),
          ...(w.signal ? { signal: String(w.signal) } : {}),
          ...(typeof w.bytes === "number" ? { bytes: w.bytes } : {}),
          ...(typeof w.lines === "number" ? { lines: w.lines } : {}),
        })),
      ),
      kill: (options?: ChildProcess.KillOptions) =>
        signalProc(conn, started.proc, signalName(options?.killSignal), {
          ...(options?.forceKillAfter === undefined ? {} : { forceKillAfterMs: forceMs(options.forceKillAfter) }),
        }).pipe(Effect.mapError((error) => platform("kill", error.message, error))),
    }
  })

/** Build the full Environment.Driver for a zone (files + spawner + spawnToFile). */
export const driver = (zone: string, conn: Connection = connectionFor()): Driver => ({
  spawner: spawner(zone, conn),
  overrides: files(zone, conn) as Partial<FilesImpl>,
  spawnToFile: (input) => spawnToFile(zone, input, conn),
  options: {
    shell: "sh",
    home: Effect.succeed(`/home/${zone}`),
    rg: Effect.succeed("rg"),
  },
})

// ---------- events (SSE) ----------

export interface ProcEvent {
  readonly seq: number
  readonly ts: string
  readonly zone: string
  readonly proc?: string
  readonly type: string
  readonly pid?: number
  readonly argv?: string[]
  readonly cwd?: string
  readonly code?: number | null
  readonly signal?: string
  readonly by?: string
  readonly reason?: string
  readonly message?: string
  readonly bytes?: number
  readonly lines?: number
}

export interface SubscribeOptions {
  readonly zone?: string
  readonly proc?: string
  readonly since?: number
}

/**
 * SSE subscription to zone-daemon's process event stream
 * (`GET /v1/events?zone=&proc=&since=`). Reconnects automatically with
 * `Last-Event-ID` so no event is missed across drops.
 */
export const subscribeEvents = (
  conn: Connection,
  options: SubscribeOptions = {},
): Stream.Stream<ProcEvent, ZoneError> =>
  Stream.callback<ProcEvent, ZoneError>((queue) =>
    Effect.gen(function* () {
      let lastSeq = options.since ?? 0
      let stopped = false
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stopped = true
        }),
      )
      const loop = async () => {
        while (!stopped) {
          const query = new URLSearchParams()
          if (options.zone) query.set("zone", options.zone)
          if (options.proc) query.set("proc", options.proc)
          if (lastSeq > 0) query.set("since", String(lastSeq))
          let res: Response
          try {
            res = await fetch(`${conn.url}/v1/events?${query.toString()}`, {
              headers: headers(conn, {
                Accept: "text/event-stream",
                ...(lastSeq > 0 ? { "Last-Event-ID": String(lastSeq) } : {}),
              }),
            })
          } catch {
            await new Promise((r) => setTimeout(r, 1000))
            continue
          }
          if (!res.ok || !res.body) {
            await new Promise((r) => setTimeout(r, 1000))
            continue
          }
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ""
          let event = ""
          let dataLines: string[] = []
          try {
            for (;;) {
              const { value, done } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let idx: number
              while ((idx = buffer.indexOf("\n")) !== -1) {
                let line = buffer.slice(0, idx)
                buffer = buffer.slice(idx + 1)
                if (line.endsWith("\r")) line = line.slice(0, -1)
                if (line === "") {
                  if (dataLines.length > 0) {
                    try {
                      const parsed = JSON.parse(dataLines.join("\n")) as ProcEvent
                      const ev = { ...parsed, type: parsed.type ?? event } as ProcEvent
                      if (typeof ev.seq === "number" && ev.seq > lastSeq) lastSeq = ev.seq
                      Queue.offerUnsafe(queue, ev)
                    } catch {
                      // ignore malformed frame
                    }
                  }
                  event = ""
                  dataLines = []
                  continue
                }
                if (line.startsWith(":")) continue
                if (line.startsWith("event:")) {
                  event = line.slice(6).trim()
                  continue
                }
                if (line.startsWith("id:")) {
                  const n = Number(line.slice(3).trim())
                  if (Number.isFinite(n) && n > lastSeq) lastSeq = n
                  continue
                }
                if (line.startsWith("data:")) dataLines.push(line.slice(5).trim())
              }
            }
          } catch {
            // connection dropped; reconnect with Last-Event-ID
          } finally {
            try {
              reader.releaseLock()
            } catch {}
          }
          if (!stopped) await new Promise((r) => setTimeout(r, 300))
        }
      }
      void loop()
    }),
  )
