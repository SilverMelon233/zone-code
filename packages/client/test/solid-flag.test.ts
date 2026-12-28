import { expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createData, type CreateDataInput } from "../src/solid"
import { ZoneCode, type ZoneCodeEvent } from "../src/promise"
import { turn, until } from "./fixture/turn"

type Listener = Parameters<CreateDataInput["event"]["listen"]>[0]

/** A data store over a fake server whose flag endpoint answers with `flag(zone)`. */
function setup(
  flag: (zone: string) => Response | Promise<Response>,
  resolve: (zone: string) => string = (zone) => zone,
) {
  const listeners = new Set<Listener>()
  const requests: string[] = []
  const api = ZoneCode.make({
    baseUrl: "http://zonecode.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      const requested = url.searchParams.get("zone") ?? "project"
      const zoneName = resolve(requested)
      const zone = { zone: zoneName, directory: `/home/${zoneName}` }
      requests.push(`${url.pathname} ${requested}`)
      if (url.pathname === "/api/experimental/flag") return flag(requested)
      if (url.pathname === "/api/location")
        return Response.json({ ...zone, project: { id: zoneName, directory: zone.directory, canonical: zone.directory } })
      if (url.pathname === "/api/project" || url.pathname === "/api/session/active")
        return Response.json(url.pathname === "/api/project" ? [] : {})
      if (url.pathname === "/api/vcs") return Response.json({ zone, data: {} })
      if (url.pathname === "/api/shell") return Response.json({ zone, data: [] })
      return Response.json({ zone, data: [] })
    },
  })
  const root = createRoot((dispose) => {
    const [status, setStatus] = createSignal<"connected" | "connecting" | "reconnecting">("connected")
    return {
      data: createData({
        api: () => api,
        directory: "/project",
        connection: { status },
        event: {
          on: () => () => {},
          listen(handler) {
            listeners.add(handler)
            return () => listeners.delete(handler)
          },
        },
      }),
      setStatus,
      dispose,
    }
  })
  const emit = (event: ZoneCodeEvent) => listeners.forEach((listener) => listener({ name: event.type, details: event }))
  const count = (zone?: string) =>
    requests.filter((request) =>
      zone ? request === `/api/experimental/flag ${zone}` : request.startsWith("/api/experimental/flag "),
    ).length
  return { ...root, emit, count, requests }
}

test("syncs a zone's flags with the zone and reads them", async () => {
  const state = { enabled: true }
  const app = setup((zone) => Response.json({ zone: { zone, directory: `/home/${zone}` }, data: { sidebar_multi_select: state.enabled } }))
  const ref = { zone: "project", directory: "/home/project" }
  try {
    expect(app.data.location.flag("sidebar_multi_select", ref)).toBe(false)
    await app.data.location.sync(ref)
    expect(app.count()).toBe(1)
    expect(app.data.location.flags.list(ref)).toEqual({ sidebar_multi_select: true })
    expect(app.data.location.flag("sidebar_multi_select", ref)).toBe(true)
    expect(app.data.location.flag("unknown", ref)).toBe(false)
  } finally {
    app.dispose()
  }
})

test("refreshes flags on config.updated and reconnect", async () => {
  const state = { enabled: false }
  const app = setup((zone) => Response.json({ zone: { zone, directory: `/home/${zone}` }, data: { sidebar_multi_select: state.enabled } }))
  const location = { zone: "project", directory: "/home/project" }
  try {
    await app.data.location.flags.sync(location)
    expect(app.data.location.flag("sidebar_multi_select", location)).toBe(false)

    state.enabled = true
    app.emit({ id: "evt_config", created: 1, type: "config.updated", zone: location, data: {} })
    await until(() => app.data.location.flag("sidebar_multi_select", location))

    state.enabled = false
    app.emit({ id: "evt_connected", created: 2, type: "server.connected", data: {} } as ZoneCodeEvent)
    await until(() => !app.data.location.flag("sidebar_multi_select", location))
    expect(app.count()).toBe(3)
  } finally {
    app.dispose()
  }
})

test("location.shutdown invalidates flags without fetching, so an evicted location isn't booted again", async () => {
  const state = { enabled: true }
  const app = setup((zone) => Response.json({ zone: { zone, directory: `/home/${zone}` }, data: { sidebar_multi_select: state.enabled } }))
  const location = { zone: "project", directory: "/home/project" }
  try {
    await app.data.location.flags.sync(location)
    expect(app.count()).toBe(1)

    state.enabled = false
    app.emit({ id: "evt_shutdown", created: 1, type: "location.shutdown", zone: location, data: {} })
    app.emit({ id: "evt_connected", created: 2, type: "server.connected", data: {} } as ZoneCodeEvent)
    await turn()
    expect(app.count()).toBe(1)
    // The last value stays until the location syncs again.
    expect(app.data.location.flag("sidebar_multi_select", location)).toBe(true)

    await app.data.location.sync(location)
    expect(app.count()).toBe(2)
    expect(app.data.location.flag("sidebar_multi_select", location)).toBe(false)
  } finally {
    app.dispose()
  }
})

test("config.updated from a location that shut down refreshes its flags again", async () => {
  const state = { enabled: true }
  const app = setup((zone) => Response.json({ zone: { zone, directory: `/home/${zone}` }, data: { sidebar_multi_select: state.enabled } }))
  const location = { zone: "project", directory: "/home/project" }
  try {
    await app.data.location.flags.sync(location)
    state.enabled = false
    app.emit({ id: "evt_shutdown", created: 1, type: "location.shutdown", zone: location, data: {} })
    app.emit({ id: "evt_connected", created: 2, type: "server.connected", data: {} } as ZoneCodeEvent)
    await turn()
    expect(app.count()).toBe(1)

    app.emit({ id: "evt_config", created: 3, type: "config.updated", zone: location, data: {} })
    await until(() => !app.data.location.flag("sidebar_multi_select", location))
    expect(app.count()).toBe(2)
  } finally {
    app.dispose()
  }
})

test("an older server without the endpoint reports every flag off without failing sync", async () => {
  const app = setup(() => new Response(null, { status: 404 }))
  try {
    await app.data.location.sync({ zone: "project", directory: "/home/project" })
    expect(app.data.location.flags.list({ zone: "project", directory: "/home/project" })).toEqual({})
    expect(app.data.location.flag("sidebar_multi_select", { zone: "project", directory: "/home/project" })).toBe(false)
  } finally {
    app.dispose()
  }
})

test("a missing location still fails the flag sync", async () => {
  const app = setup((directory) =>
    Response.json(
      { _tag: "LocationNotFoundError", location: { directory }, message: `Location not found: ${directory}` },
      { status: 404 },
    ),
  )
  try {
    const gone = { zone: "/gone", directory: "/home/gone" }
    const error = await app.data.location.flags.sync(gone).catch((error: unknown) => error)
    expect(error).toMatchObject({ _tag: "LocationNotFoundError" })
    expect(app.data.location.flags.list(gone)).toBeUndefined()
  } finally {
    app.dispose()
  }
})

test("server errors and malformed flag responses still fail the flag sync", async () => {
  for (const response of [
    () => new Response("<html>Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
    () => new Response("{", { status: 200, headers: { "content-type": "application/json" } }),
  ]) {
    const app = setup(response)
    try {
      expect(
        await app.data.location.flags.sync({ zone: "project", directory: "/home/project" }).then(
          () => undefined,
          (error: unknown) => error,
        ),
      ).toBeDefined()
      expect(app.data.location.flags.list({ zone: "project", directory: "/home/project" })).toBeUndefined()
    } finally {
      app.dispose()
    }
  }
})

test("keeps each zone's flags apart", async () => {
  const app = setup((zone) =>
    Response.json({ zone: { zone, directory: `/home/${zone}` }, data: { sidebar_multi_select: zone === "on" } }),
  )
  try {
    await Promise.all([
      app.data.location.flags.sync({ zone: "on", directory: "/home/on" }),
      app.data.location.flags.sync({ zone: "off", directory: "/home/off" }),
    ])
    expect(app.data.location.flag("sidebar_multi_select", { zone: "on", directory: "/home/on" })).toBe(true)
    expect(app.data.location.flag("sidebar_multi_select", { zone: "off", directory: "/home/off" })).toBe(false)
  } finally {
    app.dispose()
  }
})

test("syncing a zone stores flags through config, shutdown, and reconnect", async () => {
  const state = { enabled: true }
  const app = setup((zone) =>
    Response.json({ zone: { zone, directory: `/home/${zone}` }, data: { sidebar_multi_select: state.enabled } }),
  )
  const real = { zone: "real", directory: "/home/real" }
  try {
    await app.data.location.sync(real)
    expect(app.count()).toBe(1)
    expect(app.requests).toContain("/api/experimental/flag real")
    expect(app.data.location.flags.list(real)).toEqual({ sidebar_multi_select: true })
    expect(app.data.location.flag("sidebar_multi_select", real)).toBe(true)

    state.enabled = false
    app.emit({ id: "evt_config", created: 1, type: "config.updated", zone: real, data: {} })
    await until(() => !app.data.location.flag("sidebar_multi_select", real))
    expect(app.data.location.flag("sidebar_multi_select", real)).toBe(false)
    expect(app.count()).toBe(2)

    app.emit({ id: "evt_shutdown", created: 2, type: "location.shutdown", zone: real, data: {} })
    app.setStatus("reconnecting")
    app.setStatus("connected")
    app.emit({ id: "evt_connected", created: 3, type: "server.connected", data: {} } as ZoneCodeEvent)
    await turn()
    expect(app.count()).toBe(2)
  } finally {
    app.dispose()
  }
})

test("location.sync does not wait on flags before starting the other location reads", async () => {
  const pending = Promise.withResolvers<Response>()
  const app = setup(() => pending.promise)
  const location = { zone: "project", directory: "/home/project" }
  try {
    await app.data.location.syncInfo(location)
    const syncing = app.data.location.sync(location)
    await until(() => app.requests.includes("/api/vcs project"))
    expect(app.requests).toContain("/api/experimental/flag project")
    pending.resolve(Response.json({ zone: location, data: { sidebar_multi_select: true } }))
    await syncing
    expect(app.data.location.flag("sidebar_multi_select", location)).toBe(true)
  } finally {
    app.dispose()
  }
})
