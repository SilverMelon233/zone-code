import { describe, expect, test } from "bun:test"
import { ZoneDaemon } from "../src/zone/client"

// Pure unit tests for the zone-daemon client helpers (no daemon required).

describe("zone-daemon client", () => {
  test("maps workspace IDs to zone names", () => {
    expect(ZoneDaemon.zoneOfWorkspace("wrk_zone_zone001")).toBe("zone001")
    expect(ZoneDaemon.zoneOfWorkspace("wrk_zone_web")).toBe("web")
    expect(ZoneDaemon.zoneOfWorkspace("wrk_other")).toBeUndefined()
    expect(ZoneDaemon.zoneOfWorkspace("wrk_zone_")).toBeUndefined()
    expect(ZoneDaemon.zoneNameOfWorkspace("wrk_zone_selftest")).toBe("selftest")
    expect(ZoneDaemon.zoneNameOfWorkspace("zone:selftest")).toBe("selftest")
    expect(ZoneDaemon.zoneNameOfWorkspace(null)).toBe("")
  })

  test("maps zone names back to workspace IDs", () => {
    expect(ZoneDaemon.workspaceOfZone("zone001")).toBe("zone:zone001")
    expect(ZoneDaemon.workspaceOfZone("web")).toBe("zone:web")
  })

  test("reads zone_daemon url and token from zonecode.jsonc", () => {
    const fs = require("node:fs")
    const path = require("node:path")
    const os = require("node:os")
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "zonecfg-"))
    try {
      const dir = path.join(home, ".config", "zonecode")
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, "zonecode.jsonc")
      const write = (obj: unknown) => fs.writeFileSync(file, JSON.stringify(obj))

      write({ zone_daemon: { url: "http://daemon.example:8080/", token: "tok" } })
      expect(ZoneDaemon.connectionFor(ZoneDaemon.readZoneDaemonConfig(home))).toEqual({
        url: "http://daemon.example:8080",
        token: "tok",
      })

      // JSONC comments and trailing commas are accepted.
      fs.writeFileSync(
        file,
        `{\n  // zone daemon\n  "zone_daemon": { "url": "http://10.0.0.5:9000", "token": "t2", },\n}\n`,
      )
      expect(ZoneDaemon.connectionFor(ZoneDaemon.readZoneDaemonConfig(home))).toEqual({
        url: "http://10.0.0.5:9000",
        token: "t2",
      })

      write({})
      expect(ZoneDaemon.connectionFor(ZoneDaemon.readZoneDaemonConfig(home)).url).toBe("http://10.200.0.1:8080")

      // Environment variables are ignored.
      process.env.ZONECODE_AGENT_URL = "wss://ignored.example.com"
      write({ zone_daemon: { url: "http://configured:1" } })
      expect(ZoneDaemon.connectionFor(ZoneDaemon.readZoneDaemonConfig(home)).url).toBe("http://configured:1")
      delete process.env.ZONECODE_AGENT_URL
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
