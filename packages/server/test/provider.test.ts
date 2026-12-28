import { expect } from "bun:test"
import { Plugin } from "@zonecode/core/plugin"
import { Context, Effect, Layer } from "effect"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { Location } from "@zonecode/schema/location"
import { AbsolutePath } from "@zonecode/schema/schema"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createRoutes } from "../src/routes"

it.live(
  "catalog reads answer while plugin activation is still pending",
  () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped("zonecode-provider-endpoints-")
      const context = yield* Layer.build(
        createRoutes({
          password: "secret",
          database: { path: ":memory:" },
          models: { fetch: false },
          fs: { filewatcher: false },
          config: {
            directory: tmp.path,
            project: false,
            content: JSON.stringify({
              providers: {
                custom: {
                  name: "Configured Custom Provider",
                  package: "@zonecode/ai/providers/openai-compatible",
                  settings: { apiKey: "secret" },
                  models: { chat: {} },
                },
              },
              agents: { reviewer: { description: "Reviews changes" } },
            }),
          },
        }).pipe(Layer.provide(HttpServer.layerServices)),
      )
      const handler = Context.get(context, HttpRouter.HttpRouter)
        .asHttpEffect()
        .pipe(HttpEffect.toWebHandlerWith(context))
      const request = (method: "GET" | "POST", route: string) =>
        Effect.promise((signal) => {
          const url = new URL(route, "http://zonecode.local")
          url.searchParams.set("zone", tmp.zone)
          return handler(
            new Request(url, {
              method,
              headers: { authorization: `Basic ${btoa("zonecode:secret")}` },
              signal,
            }),
          )
        })
      // Boot the Location, then hold plugin readiness as an in-flight reload would.
      yield* request("GET", "/api/provider").pipe(Effect.timeout("2 seconds"))
      const locations = Context.get(context, LocationServiceMap.Service)
      const ref = Location.Ref.make({ zone: tmp.zone, directory: AbsolutePath.make(tmp.path) })
      const release = yield* Plugin.Service.use((plugin) => plugin.hold()).pipe(Effect.provide(locations.get(ref)))
      const list = yield* request("GET", "/api/provider").pipe(Effect.timeout("2 seconds"))
      expect(list.status).toBe(200)
      for (const route of ["/api/provider", "/api/agent", "/api/model", "/api/integration"]) {
        const response = yield* request("GET", route).pipe(Effect.timeout("2 seconds"))
        expect(response.status).toBe(200)
      }
      expect(yield* Effect.promise(() => list.json())).toMatchObject({
        zone: { directory: tmp.path },
        data: expect.not.arrayContaining([expect.objectContaining({ id: "custom" })]),
      })
      const get = yield* request("GET", "/api/provider/custom").pipe(Effect.timeout("2 seconds"))
      expect(get.status).toBe(404)
      expect(yield* Effect.promise(() => get.json())).toMatchObject({
        _tag: "ProviderNotFoundError",
        providerID: "custom",
      })
      yield* release
    }),
  15_000,
)
