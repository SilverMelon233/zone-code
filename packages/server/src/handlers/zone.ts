import { ZoneDaemon } from "@zonecode/core/zone/client"
import { ConflictError, InvalidRequestError } from "@zonecode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

const zoneName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

const toZoneInfo = (zone: ZoneDaemon.ZoneSummary) => ({
  name: zone.name,
  home: zone.home,
  workspaceID: zone.workspaceID,
  memoryMax: zone.memoryMax,
  cpuMax: zone.cpuMax,
  pidsMax: zone.pidsMax,
  proxy: zone.proxy,
})

const validateName = (input: string) => {
  const name = input.trim().toLowerCase()
  if (!zoneName.test(name) || name.includes("--"))
    return new InvalidRequestError({
      message: `Invalid zone name ${JSON.stringify(input)}: use lowercase letters, digits and '-', at most 63 characters, no '--'.`,
      field: "name",
    })
  return name
}

const validateLimits = (limits: { memoryMax?: number; cpuMax?: number; pidsMax?: number }) => {
  if (limits.memoryMax !== undefined && (!Number.isFinite(limits.memoryMax) || limits.memoryMax < 0))
    return new InvalidRequestError({ message: "memoryMax must be a non-negative number of bytes.", field: "memoryMax" })
  if (limits.cpuMax !== undefined && (!Number.isFinite(limits.cpuMax) || limits.cpuMax < 0))
    return new InvalidRequestError({ message: "cpuMax must be a non-negative number of cores.", field: "cpuMax" })
  if (limits.pidsMax !== undefined && (!Number.isFinite(limits.pidsMax) || limits.pidsMax < 0))
    return new InvalidRequestError({ message: "pidsMax must be a non-negative integer.", field: "pidsMax" })
  return limits
}

const validateProxy = (proxy: string | undefined) => {
  if (proxy === undefined) return proxy
  const value = proxy.trim()
  if (!value) return ""
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return new InvalidRequestError({ message: "proxy must be a valid URL.", field: "proxy" })
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase()
  if (!["http", "https", "socks5", "socks5h"].includes(scheme) || !parsed.host)
    return new InvalidRequestError({ message: "proxy must be an HTTP(S) or SOCKS URL.", field: "proxy" })
  return value
}

export const ZoneHandler = HttpApiBuilder.group(Api, "server.zone", (handlers) =>
  handlers
    .handle(
      "zone.list",
      Effect.fnUntraced(function* () {
        const list = yield* ZoneDaemon.zones().pipe(Effect.orElseSucceed(() => []))
        return { data: list.map(toZoneInfo) }
      }),
    )
    .handle(
      "zone.create",
      Effect.fnUntraced(function* (ctx) {
        const name = validateName(ctx.payload.name)
        if (name instanceof Error) return yield* Effect.fail(name)
        const limits = validateLimits(ctx.payload)
        if (limits instanceof Error) return yield* Effect.fail(limits)
        const proxy = validateProxy(ctx.payload.proxy)
        if (proxy instanceof Error) return yield* Effect.fail(proxy)
        const created = yield* ZoneDaemon.create({
          name,
          ...(limits.memoryMax === undefined ? {} : { memoryMax: limits.memoryMax }),
          ...(limits.cpuMax === undefined ? {} : { cpuMax: limits.cpuMax }),
          ...(limits.pidsMax === undefined ? {} : { pidsMax: limits.pidsMax }),
          ...(proxy === undefined ? {} : { proxy }),
        }).pipe(
          Effect.mapError((error) =>
            error.message.includes("already exists")
              ? new ConflictError({ message: error.message, resource: name })
              : new InvalidRequestError({ message: error.message, field: "name" }),
          ),
        )
        return { data: toZoneInfo(created) }
      }),
    )
    .handle(
      "zone.updateLimits",
      Effect.fnUntraced(function* (ctx) {
        const name = validateName(ctx.params.name)
        if (name instanceof Error) return yield* Effect.fail(name)
        const limits = validateLimits(ctx.payload)
        if (limits instanceof Error) return yield* Effect.fail(limits)
        const updated = yield* ZoneDaemon.updateLimits(name, {
          ...(limits.memoryMax === undefined ? {} : { memoryMax: limits.memoryMax }),
          ...(limits.cpuMax === undefined ? {} : { cpuMax: limits.cpuMax }),
          ...(limits.pidsMax === undefined ? {} : { pidsMax: limits.pidsMax }),
        }).pipe(
          Effect.mapError((error) =>
            error.message.includes("not found")
              ? new ConflictError({ message: error.message, resource: name })
              : new InvalidRequestError({ message: error.message, field: "limits" }),
          ),
        )
        return { data: toZoneInfo(updated) }
      }),
    )
    .handle(
      "zone.updateProxy",
      Effect.fnUntraced(function* (ctx) {
        const name = validateName(ctx.params.name)
        if (name instanceof Error) return yield* Effect.fail(name)
        const proxy = validateProxy(ctx.payload.proxy)
        if (proxy instanceof Error) return yield* Effect.fail(proxy)
        const updated = yield* ZoneDaemon.updateProxy(name, proxy ?? "").pipe(
          Effect.mapError((error) =>
            error.message.includes("not found")
              ? new ConflictError({ message: error.message, resource: name })
              : new InvalidRequestError({ message: error.message, field: "proxy" }),
          ),
        )
        return { data: toZoneInfo(updated) }
      }),
    ),
)
