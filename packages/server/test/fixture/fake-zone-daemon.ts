import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"

/**
 * In-process zone-daemon HTTP API for server tests.
 *
 * The server only talks to zones through zone-daemon, so tests need a real HTTP
 * endpoint at `zone_daemon.url` (read once from `~/.config/zonecode/zonecode.jsonc`).
 * This fixture implements the subset of `/v1/zones*` and `/v1/procs*` that the
 * control plane uses, backed by the host filesystem so tests exercise real files
 * and child processes inside test zone homes under `/home`.
 */

const zoneNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const marker = ".zonecode-test-zone"

const limits = new Map<string, { memoryMax: number; cpuMax: number; pidsMax: number }>()
const zoneNames = new Set<string>()
const homeRoot = "/home"

const zoneHome = (name: string) => path.join(homeRoot, name)

/** Registers a zone backed by `/home/<name>` for a server test (called by the test tmpdir fixture). */
export const registerTestZone = (name: string) => {
  zoneNames.add(name)
}

export const unregisterTestZone = (name: string) => {
  zoneNames.delete(name)
  limits.delete(name)
}

const listZones = async () => {
  return [...zoneNames]
    .filter((name) => zoneNamePattern.test(name) && !name.includes("--"))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, home: zoneHome(name) }))
}

const zoneInfo = (name: string, home: string) => {
  const lim = limits.get(name) ?? { memoryMax: 16 * 1024 ** 3, cpuMax: 4, pidsMax: 8192 }
  return { name, id: 1, ip: "10.200.1.2", home, ...lim }
}

const fileType = (stat: fs.Stats): "file" | "directory" | "symlink" | "other" => {
  if (stat.isSymbolicLink()) return "symlink"
  if (stat.isDirectory()) return "directory"
  if (stat.isFile()) return "file"
  return "other"
}

const fsInfo = (stat: fs.Stats) => ({
  type: fileType(stat),
  size: stat.size,
  mtime_ms: Math.floor(stat.mtimeMs),
})

const errorCode = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === "ENOENT" || code === "ENOTDIR") return "notfound"
  return "failed"
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const withinZone = (home: string, target: string) => {
  const relative = path.relative(home, target)
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
}

type FakeProc = {
  id: string
  zone: string
  pid: number
  argv: string[]
  cwd: string
  child: ChildProcessWithoutNullStreams
  chunks: Array<{ stream: "stdout" | "stderr"; data: Buffer }>
  waiters: Set<() => void>
  done: boolean
  code: number | null
  signal: NodeJS.Signals | null
  bytes: number
  lines: number
}

let nextProc = 0
const procs = new Map<string, FakeProc>()

const notify = (proc: FakeProc) => {
  for (const waiter of [...proc.waiters]) waiter()
}

const procEntry = (proc: FakeProc) => ({
  ok: true,
  proc: proc.id,
  zone: proc.zone,
  pid: proc.pid,
  state: proc.done ? "exited" : "running",
  argv: proc.argv,
  cwd: proc.cwd,
  bytes: proc.bytes,
  lines: proc.lines,
  ...(proc.code !== null ? { code: proc.code } : {}),
  ...(proc.signal ? { signal: proc.signal } : {}),
})

const handleFs = async (zone: string, body: Record<string, any>) => {
  const home = zoneHome(zone)
  const rawPath = typeof body.path === "string" && body.path.length > 0 ? body.path : home
  const target = path.isAbsolute(rawPath) ? rawPath : path.join(home, rawPath)
  if (!withinZone(home, target))
    return { ok: false, err_code: "failed", error: `path ${target} is outside zone ${zone}` }
  const op = String(body.op)
  try {
    switch (op) {
      case "read": {
        const real = await fsp.realpath(target).catch(() => target)
        if (!withinZone(home, real)) return { ok: false, err_code: "notfound", error: `path ${target} escapes zone` }
        const stat = await fsp.stat(target)
        if (stat.isDirectory()) return { ok: false, err_code: "wrongkind", actual: "directory", error: "is a directory" }
        if (body.range) {
          const offset = Number(body.offset ?? 0)
          const length = Number(body.length ?? 0)
          if (!Number.isFinite(offset) || !Number.isFinite(length) || offset < 0 || length < 0)
            return { ok: false, err_code: "failed", error: "invalid read range" }
          const fh = await fsp.open(target, "r")
          try {
            const available = Math.max(0, Math.min(length, stat.size - offset))
            const buf = Buffer.alloc(available)
            const { bytesRead } = await fh.read(buf, 0, available, offset)
            return { ok: true, info: fsInfo(stat), data: buf.subarray(0, bytesRead).toString("base64") }
          } finally {
            await fh.close()
          }
        }
        const data = await fsp.readFile(target)
        return { ok: true, info: fsInfo(stat), data: data.toString("base64") }
      }
      case "write": {
        await fsp.mkdir(path.dirname(target), { recursive: true })
        await fsp.writeFile(target, Buffer.from(String(body.data ?? ""), "base64"))
        return { ok: true }
      }
      case "append": {
        await fsp.mkdir(path.dirname(target), { recursive: true })
        await fsp.appendFile(target, Buffer.from(String(body.data ?? ""), "base64"))
        return { ok: true }
      }
      case "stat": {
        const stat = body.follow ? await fsp.stat(target) : await fsp.lstat(target)
        return { ok: true, info: fsInfo(stat) }
      }
      case "list": {
        const stat = await fsp.stat(target)
        if (!stat.isDirectory())
          return { ok: false, err_code: "wrongkind", actual: fileType(stat), error: "not a directory" }
        const entries = await fsp.readdir(target, { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name))
        return {
          ok: true,
          entries: entries.map((entry) => ({
            name: entry.name,
            type: entry.isSymbolicLink()
              ? "symlink"
              : entry.isDirectory()
                ? "directory"
                : entry.isFile()
                  ? "file"
                  : "other",
          })),
        }
      }
      case "remove": {
        await fsp.rm(target, { recursive: true, force: true })
        return { ok: true }
      }
      case "move": {
        let dest = path.isAbsolute(String(body.dest)) ? String(body.dest) : path.join(home, String(body.dest))
        if (!withinZone(home, dest))
          return { ok: false, err_code: "failed", error: `path ${dest} is outside zone ${zone}` }
        const destStat = await fsp.lstat(dest).catch(() => undefined)
        if (destStat?.isDirectory()) dest = path.join(dest, path.basename(target))
        await fsp.rename(target, dest)
        return { ok: true }
      }
      case "mkdir": {
        await fsp.mkdir(target, { recursive: true })
        return { ok: true }
      }
      case "realpath": {
        const real = await fsp.realpath(target)
        return { ok: true, path: real }
      }
      default:
        return { ok: false, err_code: "failed", error: `unknown fs op ${op}` }
    }
  } catch (error) {
    return { ok: false, err_code: errorCode(error), error: errorMessage(error) }
  }
}

const startProc = async (zone: string, body: Record<string, any>) => {
  const argv = Array.isArray(body.argv) ? body.argv.map(String) : []
  if (argv.length === 0) return { ok: false, error: "missing argv" }
  const cwd = typeof body.cwd === "string" && body.cwd.length > 0 ? body.cwd : zoneHome(zone)
  if (!withinZone(zoneHome(zone), path.resolve(cwd)))
    return { ok: false, error: `cwd ${cwd} is outside zone ${zone}` }
  const cwdStat = await fsp.stat(cwd).catch(() => undefined)
  if (!cwdStat?.isDirectory()) return { ok: false, error: `cwd ${cwd} does not exist` }
  const mode = String(body.mode ?? "stream")
  const outputFile = mode === "file" && typeof body.outputFile === "string" ? body.outputFile : undefined
  let outputFd: number | undefined
  if (outputFile !== undefined) {
    if (!withinZone(zoneHome(zone), path.resolve(outputFile)))
      return { ok: false, error: `path ${outputFile} is outside zone ${zone}` }
    await fsp.mkdir(path.dirname(outputFile), { recursive: true })
    outputFd = fs.openSync(outputFile, "w", 0o600)
  }
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd,
    env: { ...process.env, ...(body.env && typeof body.env === "object" ? body.env : {}) },
    stdio: "pipe",
  })
  const id = `proc_${++nextProc}`
  const proc: FakeProc = {
    id,
    zone,
    pid: child.pid ?? 0,
    argv,
    cwd,
    child,
    chunks: [],
    waiters: new Set(),
    done: false,
    code: null,
    signal: null,
    bytes: 0,
    lines: 0,
  }
  procs.set(id, proc)
  const record = (stream: "stdout" | "stderr", data: Buffer) => {
    proc.chunks.push({ stream, data })
    proc.bytes += data.length
    for (const byte of data) if (byte === 10) proc.lines += 1
    if (outputFd !== undefined) {
      try {
        fs.writeSync(outputFd, data)
      } catch {}
    }
    notify(proc)
  }
  child.stdout?.on("data", (data: Buffer) => record("stdout", data))
  child.stderr?.on("data", (data: Buffer) => record("stderr", data))
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (proc.done) return
    proc.done = true
    proc.code = code
    proc.signal = signal
    if (outputFd !== undefined) {
      try {
        fs.closeSync(outputFd)
      } catch {}
      outputFd = undefined
    }
    notify(proc)
  }
  child.on("error", () => finish(127, null))
  child.on("exit", (code, signal) => finish(code, signal))
  return { ok: true, proc: id, pid: proc.pid, zone }
}

const procOutput = (req: Request, proc: FakeProc) => {
  const encoder = new TextEncoder()
  let cursor = 0
  let offset = 0
  const stream = new ReadableStream({
    start(controller) {
      const flush = () => {
        for (; cursor < proc.chunks.length; cursor++) {
          const chunk = proc.chunks[cursor]!
          const frame = {
            offset,
            stream: chunk.stream,
            data: chunk.data.toString("base64"),
          }
          offset += chunk.data.length
          controller.enqueue(
            encoder.encode(`event: output\ndata: ${JSON.stringify(frame)}\n\n`),
          )
        }
        if (proc.done) {
          const frame = {
            state: "exited",
            ...(proc.code !== null ? { code: proc.code } : {}),
            ...(proc.signal ? { signal: proc.signal } : {}),
            bytes: proc.bytes,
            lines: proc.lines,
          }
          controller.enqueue(encoder.encode(`event: exit\ndata: ${JSON.stringify(frame)}\n\n`))
          proc.waiters.delete(waiter)
          try {
            controller.close()
          } catch {}
        }
      }
      const waiter = () => flush()
      proc.waiters.add(waiter)
      flush()
      req.signal.addEventListener("abort", () => {
        proc.waiters.delete(waiter)
        try {
          controller.close()
        } catch {}
      })
    },
  })
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } })
}

export const startFakeZoneDaemon = () => {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/v1/zones" && req.method === "GET") {
        const zones = await listZones()
        return Response.json({ ok: true, zones: zones.map((zone) => zoneInfo(zone.name, zone.home)) })
      }
      if (url.pathname === "/v1/zones" && req.method === "POST") {
        const body = (await req.json()) as { name?: string; memoryMax?: number; cpuMax?: number; pidsMax?: number }
        const name = String(body.name ?? "").toLowerCase()
        if (!zoneNamePattern.test(name) || name.includes("--"))
          return Response.json({ ok: false, error: `invalid zone name ${JSON.stringify(body.name)}` }, { status: 400 })
        const existing = (await listZones()).find((zone) => zone.name === name)
        if (existing) return Response.json({ ok: false, error: `zone ${JSON.stringify(name)} already exists` }, { status: 409 })
        const home = zoneHome(name)
        await fsp.mkdir(home, { recursive: true })
        await fsp.writeFile(path.join(home, marker), "")
        zoneNames.add(name)
        limits.set(name, {
          memoryMax: body.memoryMax ?? 16 * 1024 ** 3,
          cpuMax: body.cpuMax ?? 4,
          pidsMax: body.pidsMax ?? 8192,
        })
        return Response.json({ ok: true, zone: zoneInfo(name, home) }, { status: 201 })
      }
      const zoneMatch = url.pathname.match(/^\/v1\/zones\/([^/]+)(?:\/(.*))?$/)
      if (zoneMatch) {
        const zone = decodeURIComponent(zoneMatch[1]!)
        const sub = zoneMatch[2] ?? ""
        const home = zoneHome(zone)
        if (sub === "" && req.method === "GET") {
          if (!zoneNames.has(zone)) return Response.json({ ok: false, error: `zone ${JSON.stringify(zone)} not found` }, { status: 404 })
          return Response.json({ ok: true, ...zoneInfo(zone, home) })
        }
        if (sub === "limits" && (req.method === "PATCH" || req.method === "POST" || req.method === "PUT")) {
          const body = (await req.json()) as { memoryMax?: number; cpuMax?: number; pidsMax?: number }
          const current = zoneInfo(zone, home)
          limits.set(zone, {
            memoryMax: body.memoryMax ?? current.memoryMax,
            cpuMax: body.cpuMax ?? current.cpuMax,
            pidsMax: body.pidsMax ?? current.pidsMax,
          })
          return Response.json({ ok: true, zone: zoneInfo(zone, home) })
        }
        if (sub === "fs" && req.method === "POST") {
          const body = (await req.json()) as Record<string, any>
          return Response.json(await handleFs(zone, body))
        }
        if (sub === "procs" && req.method === "POST") {
          const body = (await req.json()) as Record<string, any>
          return Response.json(await startProc(zone, body))
        }
      }
      const procMatch = url.pathname.match(/^\/v1\/procs\/([^/]+)(?:\/(.*))?$/)
      if (procMatch) {
        const id = decodeURIComponent(procMatch[1]!)
        const sub = procMatch[2] ?? ""
        const proc = procs.get(id)
        if (!proc) return Response.json({ ok: false, error: `proc ${JSON.stringify(id)} not found` }, { status: 404 })
        if (sub === "") return Response.json(procEntry(proc))
        if (sub === "output") return procOutput(req, proc)
        if (sub === "wait") {
          if (!proc.done) await new Promise<void>((resolve) => proc.waiters.add(resolve))
          return Response.json(procEntry(proc))
        }
        if (sub === "signal") {
          const body = (await req.json().catch(() => ({}))) as { signal?: string }
          const signal = (body.signal ?? "SIGTERM") as NodeJS.Signals
          if (!proc.done) proc.child.kill(signal)
          return Response.json({ ok: true })
        }
        if (sub === "stdin") {
          const body = (await req.json().catch(() => ({}))) as { data?: string | null; eof?: boolean }
          if (body.eof || body.data == null) proc.child.stdin.end()
          else proc.child.stdin.write(Buffer.from(body.data, "base64"))
          return Response.json({ ok: true })
        }
      }
      return new Response("not found", { status: 404 })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  }
}

/** Writes `zone_daemon.url` into the isolated HOME config so the server's ZoneDaemon client reaches this fake. */
export const installFakeZoneDaemon = () => {
  const daemon = startFakeZoneDaemon()
  const home = os.homedir()
  const dir = path.join(home, ".config", "zonecode")
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "zonecode.jsonc"), JSON.stringify({ zone_daemon: { url: daemon.url, token: "test" } }))
  return daemon
}
