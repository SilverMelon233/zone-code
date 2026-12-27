import { randomBytes } from "node:crypto"
import { spawn, type ChildProcess } from "node:child_process"
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"

/**
 * Test-only in-process agent speaking the worker wire protocol (wire-v3 JSON
 * frames with a 4-byte big-endian length prefix) over a Unix socket. Files
 * live under a temporary root and commands run for real.
 */

const encode = (value: unknown) => {
  const payload = Buffer.from(JSON.stringify(value))
  const frame = Buffer.alloc(4 + payload.length)
  frame.writeUInt32BE(payload.length, 0)
  payload.copy(frame, 4)
  return frame
}

const fileType = (st: { isDirectory(): boolean; isSymbolicLink(): boolean; isFile(): boolean }) =>
  st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "directory" : st.isFile() ? "file" : "other"

interface Proc {
  readonly id: string
  readonly child: ChildProcess
  readonly pid: number
  readonly stdin: boolean
  chunks: Array<{ offset: number; stream: "stdout" | "stderr"; data: Buffer }>
  bytes: number
  lines: number
  sent: number | null
  ended: boolean
  code: number | null
  signal?: string
}

export interface AgentServer {
  readonly socket: string
  readonly root: string
  readonly runs: string[][]
  close: () => Promise<void>
}

export const start = async (): Promise<AgentServer> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "agent-test-"))
  const root = dir
  const socket = path.join(dir, "agent.sock")
  const runs: string[][] = []
  const procs = new Map<string, Proc>()
  const sockets = new Set<net.Socket>()
  const server = net.createServer((conn) => {
    sockets.add(conn)
    conn.on("close", () => sockets.delete(conn))
    const send = (value: unknown) => {
      if (!conn.destroyed) conn.write(encode(value))
    }
    const flush = (p: Proc) => {
      if (p.sent === null) return
      const from = p.sent
      for (const chunk of p.chunks) {
        if (chunk.offset + chunk.data.length <= from) continue
        const skip = Math.max(0, from - chunk.offset)
        send({
          type: "output",
          id: p.id,
          offset: chunk.offset + skip,
          stream: chunk.stream,
          data: chunk.data.subarray(skip).toString("base64"),
        })
      }
      p.sent = p.bytes
      if (!p.ended) return
      p.sent = null
      send({
        type: "exit",
        id: p.id,
        bytes: p.bytes,
        lines: p.lines,
        ...(p.code === null ? { code: null, signal: p.signal ?? "SIGTERM" } : { code: p.code }),
      })
    }
    // Paths are agent-root absolute: `/work/x` is `<root>/work/x`.
    const resolve = (p: string) => path.join(root, p.replace(/^\/+/, ""))
    send({
      type: "hello",
      protocol: 3,
      os: "linux",
      arch: "x64",
      home: root,
      shell: "sh",
      instance: randomBytes(16).toString("hex"),
      processes: [...procs.values()].map((p) => ({
        id: p.id,
        pid: p.pid,
        bytes: p.bytes,
        ...(p.ended
          ? p.code === null
            ? { state: "exited", code: null, signal: p.signal }
            : { state: "exited", code: p.code }
          : { state: "running" }),
      })),
      version: "0.2.0",
      capabilities: ["output-file"],
    })

    let buffer = Buffer.alloc(0)
    conn.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0)
        if (buffer.length < 4 + length) return
        const msg = JSON.parse(buffer.subarray(4, 4 + length).toString("utf8"))
        buffer = buffer.subarray(4 + length)
        void handle(msg).catch((error) => console.error("agent handler error", error))
      }
    })
    conn.on("error", () => {})
    conn.on("close", () => {
      for (const p of procs.values()) p.sent = null
    })

    const handle = async (msg: Record<string, any>) => {
      switch (msg.type) {
        case "fs": {
          const fail = (kind: string, message: string, extra?: Record<string, unknown>) =>
            send({ type: "fs", req: msg.req, ok: false, error: { kind, message, ...extra } })
          const p = resolve(msg.path)
          try {
            switch (msg.call) {
              case "stat": {
                const st = await lstat(p)
                send({
                  type: "fs",
                  req: msg.req,
                  ok: true,
                  result: { type: fileType(st), size: st.size, mtimeMs: Math.round(st.mtimeMs) },
                })
                return
              }
              case "list": {
                const st = await stat(p)
                if (!st.isDirectory()) return fail("wrong_kind", "not a directory", { actual: fileType(st) })
                const entries = await readdir(p, { withFileTypes: true })
                send({
                  type: "fs",
                  req: msg.req,
                  ok: true,
                  result: entries
                    .map((e) => ({
                      name: e.name,
                      type: e.isDirectory() ? "directory" : e.isSymbolicLink() ? "symlink" : e.isFile() ? "file" : "other",
                    }))
                    .sort((a, b) => a.name.localeCompare(b.name)),
                })
                return
              }
              case "read": {
                const st = await stat(p)
                if (st.isDirectory()) return fail("wrong_kind", "is a directory", { actual: "directory" })
                const bytes = Buffer.from(msg.bytes ?? "", "base64")
                const all = await readFile(p)
                let data = all
                if (msg.range) {
                  const { offset, length } = msg.range
                  data = all.subarray(offset, offset + length)
                }
                send({
                  type: "fs",
                  req: msg.req,
                  ok: true,
                  result: {
                    info: { type: fileType(st), size: st.size, mtimeMs: Math.round(st.mtimeMs) },
                    bytes: data.toString("base64"),
                  },
                })
                void bytes
                return
              }
              case "write": {
                await mkdir(path.dirname(p), { recursive: true })
                await writeFile(p, Buffer.from(msg.bytes ?? "", "base64"))
                send({ type: "fs", req: msg.req, ok: true, result: null })
                return
              }
              case "append": {
                const prev = await readFile(p).catch(() => Buffer.alloc(0))
                await mkdir(path.dirname(p), { recursive: true })
                await writeFile(p, Buffer.concat([prev, Buffer.from(msg.bytes ?? "", "base64")]))
                send({ type: "fs", req: msg.req, ok: true, result: null })
                return
              }
              case "mkdir": {
                await mkdir(p, { recursive: true })
                send({ type: "fs", req: msg.req, ok: true, result: null })
                return
              }
              case "remove": {
                await rm(p, { recursive: true, force: true })
                send({ type: "fs", req: msg.req, ok: true, result: null })
                return
              }
              case "move": {
                await rename(p, resolve(msg.to))
                send({ type: "fs", req: msg.req, ok: true, result: null })
                return
              }
              default:
                return fail("failed", `unknown fs call ${msg.call}`)
            }
          } catch (error: any) {
            if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return fail("not_found", String(error))
            return fail("failed", String(error))
          }
        }
        case "start": {
          const cwd = resolve(msg.cwd ?? root)
          runs.push(msg.argv)
          const child = spawn(msg.argv[0], msg.argv.slice(1), {
            cwd,
            env: { ...process.env, ...msg.env },
            stdio: [msg.stdin ? "pipe" : "ignore", "pipe", "pipe"],
          })
          const p: Proc = {
            id: msg.id,
            child,
            pid: child.pid ?? 0,
            stdin: !!msg.stdin,
            chunks: [],
            bytes: 0,
            lines: 0,
            sent: 0,
            ended: false,
            code: null,
          }
          procs.set(msg.id, p)
          send({ type: "started", id: p.id, pid: p.pid })
          for (const stream of ["stdout", "stderr"] as const) {
            child[stream]?.on("data", (data: Buffer) => {
              const offset = p.bytes
              p.chunks.push({ offset, stream, data })
              p.bytes += data.length
              for (const byte of data) if (byte === 10) p.lines++
              flush(p)
            })
          }
          child.on("close", (code, signal) => {
            p.ended = true
            p.code = code
            p.signal = signal ?? undefined
            flush(p)
          })
          return
        }
        case "stdin": {
          const p = procs.get(msg.id)
          if (!p || !p.child.stdin) {
            send({ type: "stdin", id: msg.id, req: msg.req, ok: false, message: "Broken pipe" })
            return
          }
          if (msg.data === null) p.child.stdin.end()
          else p.child.stdin.write(Buffer.from(msg.data, "base64"))
          send({ type: "stdin", id: msg.id, req: msg.req, ok: true })
          return
        }
        case "attach": {
          const p = procs.get(msg.id)
          if (!p) {
            send({ type: "failed", id: msg.id, request: "attach", message: "unknown process" })
            return
          }
          p.sent = msg.from ?? 0
          flush(p)
          return
        }
        case "kill": {
          const p = procs.get(msg.id)
          if (!p || p.ended) {
            send({ type: "failed", id: msg.id, request: "kill", message: "already exited" })
            return
          }
          p.child.kill(msg.signal ?? "SIGTERM")
          return
        }
        case "release": {
          procs.delete(msg.id)
          return
        }
        case "update": {
          send({ type: "update", req: msg.req, ok: false, reason: "unsupported" })
          return
        }
        default:
          return
      }
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socket, resolve)
  })
  return {
    socket,
    root: dir,
    runs,
    close: async () => {
      for (const p of procs.values()) p.child.kill("SIGKILL")
      for (const s of sockets) s.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    },
  }
}
