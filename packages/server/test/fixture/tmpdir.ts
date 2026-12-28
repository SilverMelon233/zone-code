import fs from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { installFakeZoneDaemon, registerTestZone, unregisterTestZone } from "./fake-zone-daemon"

type TempDir = { readonly path: string; readonly zone: string }

let nextZone = 0
let nextDir = 0
let installed = false
const ensureDaemon = () => {
  if (!installed) {
    installFakeZoneDaemon()
    installed = true
  }
}

/**
 * Server tests run in zone-only mode: every location must be inside a `/home/<zone>` that
 * zone-daemon serves. Each `tmpdir()` gets its own test zone whose home is the temp directory
 * itself, so tests can use the returned path as a session location.
 */
const makeZone = async () => {
  ensureDaemon()
  const zone = `test-${process.pid}-${++nextZone}-${Math.random().toString(36).slice(2, 8)}`
  const home = path.join("/home", zone)
  await fs.mkdir(home, { recursive: true })
  registerTestZone(zone)
  const dir = await fs.realpath(home)
  return { dir, zone }
}

/** A nested temporary directory inside the process's shared test zone (not itself a session location). */
const makeSubdir = async (prefix: string) => {
  ensureDaemon()
  const zone = `test-${process.pid}-shared`
  const home = path.join("/home", zone)
  await fs.mkdir(home, { recursive: true })
  registerTestZone(zone)
  const dir = await fs.realpath(await fs.mkdtemp(path.join(home, `${prefix}${++nextDir}-`)))
  return { dir, zone }
}

const cleanup = async (dir: string, zone: string) => {
  unregisterTestZone(zone)
  await fs.rm(dir, { recursive: true, force: true })
}

export const tmpdir = async (_prefix?: string) => {
  const { dir, zone } = await makeZone()
  return {
    path: dir,
    zone,
    [Symbol.asyncDispose]() {
      return cleanup(dir, zone)
    },
  }
}

export const tmpdirScoped = (_prefix?: string) =>
  Effect.acquireRelease(
    Effect.tryPromise(() => makeZone()),
    ({ dir, zone }) => Effect.tryPromise(() => cleanup(dir, zone)).pipe(Effect.orDie),
  ).pipe(Effect.map(({ dir, zone }) => ({ path: dir, zone })))

export const withTempDir = <A, E, R>(_prefix: string | undefined, body: (tmp: TempDir) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.tryPromise(() => makeZone()),
    ({ dir, zone }) => body({ path: dir, zone }),
    ({ dir, zone }) => Effect.tryPromise(() => cleanup(dir, zone)).pipe(Effect.orDie),
  )

/** Registers a fresh zone home at `/home/<zone>` (without a temp directory inside) for a test. */
export const testZone = async () => tmpdir()
export const testZoneScoped = () => tmpdirScoped()

void makeSubdir
