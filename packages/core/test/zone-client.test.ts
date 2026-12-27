import { describe, expect, test } from "bun:test"
import { Agent } from "../src/agent/client"

// Pure unit tests for the agent client helpers (no agent required).

describe("agent client", () => {
  test("maps workspace IDs to agent names", () => {
    expect(Agent.agentOfWorkspace("wrk_zone_zone001")).toBe("zone001")
    expect(Agent.agentOfWorkspace("wrk_zone_web")).toBe("web")
    expect(Agent.agentOfWorkspace("wrk_other")).toBeUndefined()
    expect(Agent.agentOfWorkspace("wrk_zone_")).toBeUndefined()
  })

  test("maps agent names back to workspace IDs", () => {
    expect(Agent.workspaceOfAgent("zone001")).toBe("wrk_zone_zone001")
    expect(Agent.workspaceOfAgent("web")).toBe("wrk_zone_web")
  })

  test("resolves unix sockets and ws url templates from zonecode.jsonc", () => {
    const prevHome = process.env.HOME
    const home = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "zonecfg-"))
    try {
      process.env.HOME = home
      const dir = require("node:path").join(home, ".config", "zonecode")
      require("node:fs").mkdirSync(dir, { recursive: true })
      const write = (obj: unknown) =>
        require("node:fs").writeFileSync(require("node:path").join(dir, "zonecode.jsonc"), JSON.stringify(obj))

      const endpoint = (agent: string) => Agent.endpointFor(agent, Agent.readZoneAgentsConfig(home))

      write({ zone_agents: {} })
      expect(endpoint("zone001").url).toBe("unix:/root/zones/agents/zone001.sock")

      write({ zone_agents: { url: "wss://agent.{zone}.sandbox.example.com", token: "tok" } })
      expect(endpoint("zone001")).toEqual({
        url: "wss://agent.zone001.sandbox.example.com",
        token: "tok",
      })

      write({ zone_agents: { dir: "/srv/agents", agents: { web: "/srv/web.sock" } } })
      expect(endpoint("web").url).toBe("unix:/srv/web.sock")
      expect(endpoint("zone002").url).toBe("unix:/srv/agents/zone002.sock")

      // No environment variables influence resolution.
      process.env.ZONECODE_AGENT_URL = "wss://ignored.example.com"
      expect(endpoint("zone002").url).toBe("unix:/srv/agents/zone002.sock")
      delete process.env.ZONECODE_AGENT_URL
    } finally {
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
      require("node:fs").rmSync(home, { recursive: true, force: true })
    }
  })
})
