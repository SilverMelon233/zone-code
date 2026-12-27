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

  test("resolves unix sockets and ws url templates", () => {
    const prev = { url: process.env.ZONECODE_AGENT_URL, agents: process.env.ZONECODE_AGENTS }
    try {
      delete process.env.ZONECODE_AGENTS
      delete process.env.ZONECODE_AGENT_URL
      expect(Agent.endpointFor("zone001").url).toBe("unix:/root/zones/agents/zone001.sock")
      process.env.ZONECODE_AGENT_URL = "wss://agent.{zone}.sandbox.example.com"
      expect(Agent.endpointFor("zone001").url).toBe("wss://agent.zone001.sandbox.example.com")
      process.env.ZONECODE_AGENTS = "web=/srv/web.sock"
      expect(Agent.endpointFor("web").url).toBe("unix:/srv/web.sock")
      expect(Agent.endpointFor("zone002").url).toBe("wss://agent.zone002.sandbox.example.com")
    } finally {
      if (prev.url === undefined) delete process.env.ZONECODE_AGENT_URL
      else process.env.ZONECODE_AGENT_URL = prev.url
      if (prev.agents === undefined) delete process.env.ZONECODE_AGENTS
      else process.env.ZONECODE_AGENTS = prev.agents
    }
  })
})
