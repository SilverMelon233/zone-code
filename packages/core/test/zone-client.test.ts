import { describe, expect, test } from "bun:test"
import { Zone } from "../src/zone/client"

// Pure unit tests for the zone client helpers (no daemon required).

describe("zone client", () => {
  test("maps workspace IDs to zone names", () => {
    expect(Zone.zoneOfWorkspace("wrk_zone_zone001")).toBe("zone001")
    expect(Zone.zoneOfWorkspace("wrk_zone_web")).toBe("web")
    expect(Zone.zoneOfWorkspace("wrk_other")).toBeUndefined()
    expect(Zone.zoneOfWorkspace("wrk_zone_")).toBeUndefined()
  })

  test("maps zone names back to workspace IDs", () => {
    expect(Zone.workspaceOfZone("zone001")).toBe("wrk_zone_zone001")
    expect(Zone.workspaceOfZone("web")).toBe("wrk_zone_web")
  })
})
