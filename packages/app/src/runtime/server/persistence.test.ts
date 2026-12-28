import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ModelState, ServerState } from "./persistence"
import { Persistence } from "@/runtime/persistence/schema"

const initial = {
  list: [],
  hidden: {},
  lastZoneID: {},
  usedZoneIDs: {},
  closedZoneIDs: {},
  hostnames: {},
}

function serverSchema() {
  return Persistence.withInitial(ServerState, initial)
}

describe("server persistence schema", () => {
  test("migrates legacy auth and writes only current server objects", () => {
    const schema = serverSchema()

    const input = {
      list: [
        "http://localhost:4096",
        { url: "https://flat.example", username: "legacy", password: "first" },
        {
          type: "http",
          displayName: "Remote",
          label: "Production",
          authToken: true,
          http: { url: "https://nested.example", username: "legacy", password: "second" },
        },
      ],
      lastZoneID: { local: "zone" },
    }

    const state = Schema.decodeUnknownSync(schema)(input)
    expect(state).toEqual({
      list: [
        { type: "http", http: { url: "http://localhost:4096" } },
        { type: "http", http: { url: "https://flat.example", password: "first" } },
        {
          type: "http",
          displayName: "Remote",
          label: "Production",
          authToken: true,
          http: { url: "https://nested.example", password: "second" },
        },
      ],
      hidden: {},
      lastZoneID: { local: "zone" },
      usedZoneIDs: {},
      closedZoneIDs: {},
      hostnames: {},
    })
    expect(input.list[1]).toHaveProperty("username", "legacy")
    const encoded = Schema.encodeSync(schema)(state)
    expect(encoded).toEqual(state)
    expect(Schema.decodeUnknownSync(schema)(encoded)).toEqual(state)
  })

  test("defaults missing or malformed fields and drops invalid entries independently", () => {
    const decode = Schema.decodeUnknownSync(serverSchema())
    expect(decode({})).toEqual(initial)
    expect(decode({ list: null, hidden: [], lastZoneID: 1, usedZoneIDs: [] })).toEqual(initial)
    expect(
      decode({
        list: [null, 1, {}, { type: "http", http: { url: 12 } }, "https://valid.example"],
        lastZoneID: { local: "zone", remote: 1 },
        usedZoneIDs: { local: ["zone", 1, null], remote: "bad" },
      }),
    ).toEqual({
      ...initial,
      list: [{ type: "http", http: { url: "https://valid.example" } }],
      lastZoneID: { local: "zone" },
      usedZoneIDs: { local: ["zone"], remote: [] },
    })
  })
})

describe("model persistence schema", () => {
  test("defaults missing state and keeps valid entries beside malformed entries", () => {
    const decode = Schema.decodeUnknownSync(
      Persistence.withInitial(ModelState, { user: [], recent: [], favorite: [], variant: {} }),
    )

    expect(decode({})).toEqual({ user: [], recent: [], favorite: [], variant: {} })
    expect(decode({ user: null, recent: 1, favorite: "x", variant: [] })).toEqual({
      user: [],
      recent: [],
      favorite: [],
      variant: {},
    })

    const state = decode({
      user: [
        null,
        { providerID: "provider", modelID: "model", visibility: "show", favorite: true },
        { providerID: "provider", modelID: "invalid", visibility: "invalid" },
        { providerID: "provider", modelID: "hidden", visibility: "hide" },
      ],
      recent: [false, { providerID: "provider", modelID: "model" }, { providerID: "missing-model" }],
      favorite: [{ providerID: "provider", modelID: "model" }, { modelID: "missing-provider" }],
      variant: { model: "high" },
    })

    expect(state).toEqual({
      user: [
        { providerID: "provider", modelID: "model", visibility: "show", favorite: true },
        { providerID: "provider", modelID: "hidden", visibility: "hide" },
      ],
      recent: [{ providerID: "provider", modelID: "model" }],
      favorite: [{ providerID: "provider", modelID: "model" }],
      variant: { model: "high" },
    })
    expect(Schema.encodeSync(ModelState)(state)).toEqual(state)
  })
})
