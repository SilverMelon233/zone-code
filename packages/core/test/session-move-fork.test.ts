import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { ChatCompletions } from "@zonecode/ai/apis"
import { TestLLM } from "@zonecode/ai/testing"
import { Agent } from "@zonecode/core/agent"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { LayerNodePlatform } from "@zonecode/core/effect/app-node-platform"
import { Watcher } from "@zonecode/core/filesystem/watcher"
import { Job } from "@zonecode/core/job"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { Model } from "@zonecode/core/model"
import { Provider } from "@zonecode/core/provider"
import { AbsolutePath } from "@zonecode/core/schema"
import { Session } from "@zonecode/core/session"
import { SessionRunnerModel } from "@zonecode/core/session/runner/model"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Global } from "@zonecode/util/global"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { testEffect } from "./lib/effect"
import { languageModel } from "../../ai/test/lib/model"
import { memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector } from "./fixture/location"

// CORE-13: a move wakes the fork to apply the Location handoff, and that drain also promotes the
// pending <fork-notice> steer, so a fresh fork burns a model turn with no user prompt.
const llmLayer = TestLLM.layer({ fallback: TestLLM.text("Unexpected turn", "unexpected") })
const it = testEffect(
  Layer.merge(
    llmLayer,
    AppNodeBuilder.build(LayerNode.group([Session.node, Job.node, LocationServiceMap.node]), [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      Watcher.node.replace(Watcher.configured({ enabled: false })),
      LayerNodePlatform.aiClient.replace(llmLayer),
      SessionRunnerModel.node.replace(
        Layer.succeed(SessionRunnerModel.Service, {
          select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
          resolve: () =>
            Effect.succeed(
              SessionRunnerModel.resolved(
                languageModel({
                  id: "test",
                  provider: "test",
                  api: ChatCompletions.with({ baseURL: "https://api.openai.com/v1", metadataKey: "openai" }),
                }),
                {
                  capabilities: { tools: false, input: ["text"], output: ["text"] },
                  cost: [],
                  limit: { context: 200_000, output: 32_000 },
                },
              ),
            ),
        }),
      ), memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector ]),
  ),
)

describe("Session move on a fresh fork", () => {
  it.live(
    "does not run the pending fork notice as a model turn",
    () =>
      Effect.gen(function* () {
        const destination = "/home/movetest/dest"
        yield* Effect.promise(async () => {
          const { mkdir } = await import("fs/promises")
          await mkdir(destination, { recursive: true })
        })
        const sessions = yield* Session.Service
        const llm = yield* TestLLM.Test
        const session = yield* sessions.create({
          zone: "movetest",
          agent: Agent.ID.make("build"),
          title: "Fork source",
          model: Model.Ref.make({ id: Model.ID.make("model"), providerID: Provider.ID.make("test") }),
        })

        yield* sessions.prompt({ sessionID: session.id, text: "alpha" })
        yield* sessions.wait(session.id)
        expect(yield* llm.requests()).toHaveLength(1)

        const fork = yield* sessions.fork({ sessionID: session.id })
        // The fork notice is admitted without a wake: it waits for the fork's first real turn.
        expect((yield* sessions.inbox(fork.id)).map((item) => item.type)).toEqual(["synthetic"])
        expect(yield* llm.requests()).toHaveLength(1)

        yield* sessions.move({ sessionID: fork.id, directory: AbsolutePath.make(destination) })
        yield* sessions.wait(fork.id)

        // Applying the move must not promote the notice or start a model turn without a user prompt.
        expect(yield* llm.requests()).toHaveLength(1)
        // The notice stays parked until the fork receives real input.
        expect((yield* sessions.inbox(fork.id)).map((item) => item.type)).toEqual(["synthetic"])
      }).pipe(Effect.timeout("30 seconds")),
    { timeout: 30_000 },
  )
})
