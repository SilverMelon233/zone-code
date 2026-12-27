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
})
