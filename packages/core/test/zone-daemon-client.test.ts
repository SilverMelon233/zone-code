import { describe, expect } from "bun:test"
import { Effect, Stream } from "effect"
import { ChildProcess } from "effect/process"
import { Environment } from "../src/environment/index"
import { ZoneDaemon } from "../src/zone/client"
import { Workspace } from "../src/workspace"
import { it } from "./lib/effect"

const text = (value: string) => new TextEncoder().encode(value)
const utf8 = new TextDecoder()

/** Minimal in-memory zone-daemon HTTP API for client tests. */
const startFakeDaemon = () => {
  const files = new Map<string, string>()
  const procs = new Map<string, { argv: string[]; cwd: string; mode: string; outputFile?: string; done: boolean; code: number }>()
  let seq = 0
  const events: ZoneDaemon.ProcEvent[] = []
  const emit = (ev: Omit<ZoneDaemon.ProcEvent, "seq" | "ts">) => {
    const full = { ...ev, seq: ++seq, ts: new Date().toISOString() } as ZoneDaemon.ProcEvent
    events.push(full)
    for (const ctrl of eventWaiters) ctrl()
    return full
  }
  const eventWaiters = new Set<() => void>()
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/v1/events") {
        const zone = url.searchParams.get("zone") ?? ""
        const since = Number(url.searchParams.get("since") ?? "0")
        const encoder = new TextEncoder()
        let cursor = since
        const stream = new ReadableStream({
          start(controller) {
            const flush = () => {
              for (const ev of events) {
                if (ev.seq <= cursor) continue
                if (zone && ev.zone !== zone) continue
                cursor = ev.seq
                controller.enqueue(
                  encoder.encode(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`),
                )
              }
            }
            flush()
            const waiter = () => flush()
            eventWaiters.add(waiter)
            req.signal.addEventListener("abort", () => {
              eventWaiters.delete(waiter)
              try {
                controller.close()
              } catch {}
            })
          },
        })
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } })
      }
      const zoneMatch = url.pathname.match(/^\/v1\/zones\/([^/]+)(?:\/(.*))?$/)
      if (zoneMatch) {
        const zone = decodeURIComponent(zoneMatch[1])
        const sub = zoneMatch[2] ?? ""
        if (sub === "" && req.method === "GET")
          return Response.json({ ok: true, name: zone, id: 1, ip: "10.200.1.2", home: `/home/${zone}`, memoryMax: 1, cpuMax: 1, pidsMax: 1 })
        if (sub === "fs" && req.method === "POST") {
          const body = (await req.json()) as Record<string, any>
          const path = String(body.path)
          if (!path.startsWith(`/home/${zone}`))
            return Response.json({ ok: false, err_code: "failed", error: `path ${path} is outside zone` })
          switch (body.op) {
            case "write":
              files.set(path, String(body.data ?? ""))
              return Response.json({ ok: true })
            case "append":
              files.set(path, (files.get(path) ?? "") + String(body.data ?? ""))
              return Response.json({ ok: true })
            case "read":
              return Response.json({
                ok: true,
                info: { type: "file", size: Buffer.from(files.get(path) ?? "", "base64").length, mtime_ms: 1 },
                data: files.get(path) ?? "",
              })
            case "stat":
              return Response.json({ ok: true, info: { type: "file", size: 1, mtime_ms: 1 } })
            case "list":
              return Response.json({ ok: true, entries: [{ name: "a.txt", type: "file" }] })
            default:
              return Response.json({ ok: true })
          }
        }
        if (sub === "procs" && req.method === "POST") {
          const body = (await req.json()) as Record<string, any>
          const id = `proc_${procs.size + 1}`
          procs.set(id, {
            argv: body.argv,
            cwd: body.cwd,
            mode: body.mode ?? "stream",
            ...(body.outputFile ? { outputFile: body.outputFile } : {}),
            done: false,
            code: 3,
          })
          if (body.mode === "file" && body.outputFile)
            files.set(String(body.outputFile), Buffer.from("to-file\n").toString("base64"))
          emit({ zone, proc: id, type: "proc.start", argv: body.argv, cwd: body.cwd })
          emit({ zone, proc: id, type: "proc.started", pid: 100 + procs.size })
          return Response.json({ ok: true, proc: id, pid: 100 + procs.size })
        }
      }
      const procMatch = url.pathname.match(/^\/v1\/procs\/([^/]+)(?:\/(.*))?$/)
      if (procMatch) {
        const id = decodeURIComponent(procMatch[1])
        const sub = procMatch[2] ?? ""
        const p = procs.get(id)
        if (!p) return Response.json({ ok: false, error: "not found" }, { status: 404 })
        const zone = "zone001"
        if (sub === "output") {
          const encoder = new TextEncoder()
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `event: output\ndata: ${JSON.stringify({ offset: 0, stream: "stdout", data: Buffer.from("hi\n").toString("base64") })}\n\n`,
                ),
              )
              controller.enqueue(
                encoder.encode(
                  `event: exit\ndata: ${JSON.stringify({ state: "exited", code: p.code, bytes: 3, lines: 1 })}\n\n`,
                ),
              )
              controller.close()
              p.done = true
              if (p.mode === "file" && p.outputFile) files.set(p.outputFile, Buffer.from("to-file\n").toString("base64"))
              emit({ zone, proc: id, type: "proc.exit", code: p.code, bytes: 3, lines: 1 })
            },
          })
          return new Response(stream, { headers: { "Content-Type": "text/event-stream" } })
        }
        if (sub === "wait") {
          return Response.json({ ok: true, proc: id, zone, state: "exited", code: p.code, bytes: 3, lines: 1 })
        }
        if (sub === "signal") {
          emit({ zone, proc: id, type: "proc.killed", signal: "SIGTERM", by: "client" })
          return Response.json({ ok: true })
        }
        if (sub === "stdin") return Response.json({ ok: true })
      }
      return new Response("not found", { status: 404 })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    events,
    files,
    stop: () => server.stop(true),
  }
}

describe("ZoneDaemon.driver", () => {
  it.live("runs files, spawn (SSE output), spawnToFile and event subscription", () =>
    Effect.gen(function* () {
      const fake = yield* Effect.acquireRelease(
        Effect.sync(() => startFakeDaemon()),
        (f) => Effect.sync(() => f.stop()),
      )
      const conn: ZoneDaemon.Connection = { url: fake.url, token: "tok" }
      const driver = ZoneDaemon.driver("zone001", conn)
      const env = Environment.workspace(Workspace.ID.make("wrk_zone_zone001"), driver)

      yield* env.files.write("/home/zone001/a.txt", text("hello"))
      expect(utf8.decode((yield* env.files.read("/home/zone001/a.txt")).bytes)).toBe("hello")
      const escape = yield* env.files.read("/etc/passwd").pipe(Effect.flip)
      expect(escape._tag).toBe("Environment.Failed")

      const handle = yield* env.spawner.spawn(ChildProcess.make("sh", ["-c", "echo hi"], { cwd: "/home/zone001" }))
      const out = yield* Stream.mkString(Stream.decodeText(handle.all)).pipe(Effect.timeout("3 seconds"))
      expect(out).toBe("hi\n")
      void handle

      const sf = yield* env.spawnToFile!({
        command: "sh",
        args: ["-c", "echo to-file"],
        cwd: "/home/zone001",
        env: {},
        outputFile: "/home/zone001/out.log",
      })
      const sfExit = yield* sf.exit
      expect(sfExit.code).toBe(3)
      expect(utf8.decode((yield* env.files.read("/home/zone001/out.log")).bytes)).toBe("to-file\n")

      // Event stream delivers lifecycle events for the zone.
      const seen = yield* Stream.runCollect(
        ZoneDaemon.subscribeEvents(conn, { zone: "zone001", since: 0 }).pipe(Stream.take(4)),
      )
      const types = Array.from(seen).map((ev) => ev.type)
      expect(types).toContain("proc.start")
      expect(types).toContain("proc.exit")
    }),
  )
})
