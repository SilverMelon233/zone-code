import { TestAI } from "../../ai/src/testing"
import { expect } from "bun:test"
import { Agent } from "@zonecode/core/agent"
import { App } from "@zonecode/core/app"
import { Database } from "@zonecode/core/database/database"
import { aiClient } from "@zonecode/core/effect/app-node-platform"
import { Flag } from "@zonecode/core/flag"
import { Image } from "@zonecode/core/image"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { Session } from "@zonecode/core/session"
import { BlobStore } from "@zonecode/core/blob-store"
import { SessionRunnerModel } from "@zonecode/core/session/runner/model"
import { BlobV2Table } from "@zonecode/core/blob-store/sql"
import { SessionMessageTable } from "@zonecode/core/session/sql"
import { SessionStored } from "@zonecode/core/session/stored"
import { Location } from "@zonecode/schema/location"
import { AbsolutePath } from "@zonecode/schema/schema"
import { Global } from "@zonecode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/src/testing"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { imagePassthrough } from "../../core/test/lib/image"
import { createEmbeddedRoutes } from "../src/routes"
import { languageModel } from "../../ai/test/lib/model"

const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const pngHash = BlobStore.Bytes.of(Buffer.from(pngBase64, "base64")).hash

const runChannel = (channel: "dev" | "latest") =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped(`zonecode-flag-channel-${channel}-`)
    const location = Location.Ref.make({ directory: AbsolutePath.make(dir.path) })
    const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.layer()))
    const model = SessionRunnerModel.resolved(
      languageModel({
        id: "flag-channel-model",
        provider: "test",
        api: OpenAIChat.api.with({ baseURL: "https://api.openai.com/v1", metadataKey: "openai" }),
      }),
      {
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        cost: [],
        limit: { context: 200_000, output: 8_192 },
      },
    )

    const context = yield* Layer.build(
      createEmbeddedRoutes(
        {
          app: { channel, version: "test" },
          database: { path: ":memory:" },
          config: { project: false, claude: false },
          models: { fetch: false, snapshot: false },
          fs: { filewatcher: false, fff: false },
        },
        [
          Global.node.replace(tempGlobalLayer),
          aiClient.replace(TestAI.layer(llm)),
          SessionRunnerModel.node.replace(
            Layer.succeed(SessionRunnerModel.Service, {
              select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
              resolve: () => Effect.succeed(model),
            }),
          ),
          Image.node.replace(imagePassthrough),
        ],
      ).pipe(Layer.provide(HttpServer.layerServices)),
    )

    const sessions = Context.get(context, Session.Service)
    const locations = Context.get(context, LocationServiceMap.Service)
    const { db } = Context.get(context, Database.Service)
    expect(Context.get(context, App.Service)).toEqual({ name: "zonecode", version: "test", channel })

    const session = yield* sessions.create({
      title: `channel-${channel}`,
      agent: Agent.ID.make("build"),
      model: model.ref,
      location,
    })

    expect(yield* App.Service.pipe(Effect.provide(locations.get(session.location)))).toEqual({
      name: "zonecode",
      version: "test",
      channel,
    })

    yield* llm.push(TestLLM.text("done", "text_1"))

    const admitted = yield* sessions.prompt({
      sessionID: session.id,
      text: "store image",
      files: [{ uri: `data:image/png;base64,${pngBase64}`, name: "shot.png" }],
    })
    yield* sessions.wait(session.id)

    const blobs = yield* db.select({ hash: BlobV2Table.hash }).from(BlobV2Table).all().pipe(Effect.orDie)
    const rows = yield* db.select().from(SessionMessageTable).all().pipe(Effect.orDie)
    const userRow = rows.find((row) => row.id === admitted.id)

    return {
      blobs,
      userFiles: userRow && "files" in userRow.data ? userRow.data.files : undefined,
    }
  }).pipe(Effect.provideService(Flag.Overrides, undefined), Effect.scoped)

it.live("enables media_blob by default on dev builds", () =>
  Effect.gen(function* () {
    expect(yield* runChannel("dev")).toEqual({
      blobs: [{ hash: pngHash }],
      userFiles: [{ uri: SessionStored.ref(pngHash), mime: "image/png", name: "shot.png", source: { type: "inline" } }],
    })
  }),
)

it.live("keeps media_blob off by default on latest builds", () =>
  Effect.gen(function* () {
    expect(yield* runChannel("latest")).toEqual({
      blobs: [],
      userFiles: [{ data: pngBase64, mime: "image/png", name: "shot.png", source: { type: "inline" } }],
    })
  }),
)
