import { Agent } from "@zonecode/core/agent"
import { App } from "@zonecode/core/app"
import { Artifact } from "@zonecode/core/artifact"
import { BlobStore } from "@zonecode/core/blob-store"
import { AISDK } from "@zonecode/core/aisdk"
import { Command } from "@zonecode/core/command"
import { Config } from "@zonecode/core/config"
import { Credential } from "@zonecode/core/credential"
import { Database } from "@zonecode/core/database/database"
import { aiHttpClient } from "@zonecode/core/effect/app-node-platform"
import { Environment } from "@zonecode/core/environment/index"
import { FileAccess } from "@zonecode/core/file-access"
import { Flag } from "@zonecode/core/flag"
import { LayerNodePlatform } from "@zonecode/util/effect/app-node-platform"
import { AppProcess } from "@zonecode/util/process"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Bus } from "@zonecode/core/bus"
import { FileSystem } from "@zonecode/core/filesystem"
import { FSUtil } from "@zonecode/util/fs-util"
import { Global } from "@zonecode/util/global"
import { Form } from "@zonecode/core/form"
import { Generate } from "@zonecode/core/generate"
import { InstructionDiscovery } from "@zonecode/core/instruction-discovery"
import { Identity } from "@zonecode/core/identity"
import { Integration } from "@zonecode/core/integration"
import { Job } from "@zonecode/core/job"
import { KV } from "@zonecode/core/kv"
import { Location } from "@zonecode/core/location"
import { Machines } from "@zonecode/core/machine/machines"
import { Model } from "@zonecode/core/model"
import { ModelsDev } from "@zonecode/core/models-dev"
import { Npm } from "@zonecode/util/npm"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHooks } from "@zonecode/core/plugin/hooks"
import { ClaudeWebSearch } from "@zonecode/core/plugin/provider/claude-agent/claude/websearch"
import { ProviderRefresh } from "@zonecode/core/plugin/provider/refresh"
import { Provider } from "@zonecode/core/provider"
import { PushList } from "@zonecode/core/push/list"
import { PushSender } from "@zonecode/core/push/sender"
import { Session } from "@zonecode/core/session"
import { SessionInbox } from "@zonecode/core/session/inbox"
import { SessionRunnerModel } from "@zonecode/core/session/runner/model"
import { SharedCache } from "@zonecode/core/shared-cache"
import { InstructionEntry } from "@zonecode/core/session/instruction-entry"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { AbsolutePath } from "@zonecode/core/schema"
import { Permission } from "@zonecode/core/permission"
import { Project } from "@zonecode/core/project"
import { Reference } from "@zonecode/core/reference"
import { Rpc } from "@zonecode/core/rpc"
import { Watcher } from "@zonecode/core/filesystem/watcher"
import { Tool } from "@zonecode/core/tool"
import { Vcs } from "@zonecode/core/vcs"
import { VideoGeneration } from "@zonecode/core/video-generation"
import { WebSearch } from "@zonecode/core/websearch"
import { Worktree } from "@zonecode/core/worktree"
import { WorktreeStrategies } from "@zonecode/core/worktree/strategies"
import { Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { CrossSpawnSpawner } from "@zonecode/util/cross-spawn-spawner"
import { makeLocationNode } from "@zonecode/util/effect/app-node"
import { memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector } from "../fixture/location"
import { offlineModels } from "../fixture/models"

const npmLayer = Layer.succeed(
  Npm.Service,
  Npm.Service.of({
    add: (name) => Effect.succeed({ directory: "", name }),
    resolve: (name) => Effect.succeed({ directory: "", name }),
    check: () => Effect.succeed(false),
    update: (name) => Effect.succeed({ directory: "", name }),
    follows: () => Effect.succeed(false),
    reject: () => Effect.succeed(false),
    which: () => Effect.undefined,
  }),
)

const generateLayer = Layer.succeed(
  Generate.Service,
  Generate.Service.of({
    text: () => Effect.succeed(""),
    speech: () => Effect.die("unused"),
    image: () => Effect.die("unused"),
    decisions: () => Effect.die("unused"),
    transcription: () => Effect.die("unused"),
    video: {
      start: () => Effect.die("unused"),
      status: () => Effect.die("unused"),
      result: () => Effect.die("unused"),
      cancel: () => Effect.die("unused"),
    },
  }),
)

// Plugin tests create sessions in zone "test"; their ambient Location must be that zone's root so plugin
// callbacks (forms, tools) resolve the same Location instance the Session belongs to.
const sessionLocationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of({
    directory: AbsolutePath.make("/home/test"),
    zone: "test",
    project: {
      id: Project.ID.global,
      directory: AbsolutePath.make("/home/test"),
      canonical: AbsolutePath.make("/home/test"),
    },
  }),
)

const configLayer = Config.testLayer()

const permissionLayer = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: (input) => Effect.succeed({ id: input.id ?? Permission.ID.create(), effect: "ask" }),
    assert: () => Effect.void,
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    nested: () => Effect.void,
  }),
)

export const makePluginTestLayer = (
  permission = permissionLayer,
  generate = generateLayer,
  replacements: LayerNode.Replacements = [],
) =>
  AppNodeBuilder.build(
    LayerNode.group([
      App.node,
      AppProcess.node,
      FileSystem.node,
      FSUtil.node,
      Location.node,
      Npm.node,
      Credential.node,
      Config.node,
      Flag.node,
      Database.node,
      Environment.node,
      FileAccess.node,
      Global.node,
      Bus.node,
      Form.node,
      Generate.node,
      LayerNodePlatform.httpClient,
      aiHttpClient,
      Plugin.node,
      ProviderRefresh.node,
      Agent.node,
      Artifact.node,
      AISDK.node,
      BlobStore.node,
      ClaudeWebSearch.node,
      Provider.node,
      Model.node,
      ModelsDev.node,
      Command.node,
      InstructionDiscovery.node,
      Identity.node,
      Integration.node,
      Job.node,
      KV.node,
      Machines.node,
      SessionInbox.node,
      Session.node,
      SessionRunnerModel.node,
      SharedCache.node,
      InstructionEntry.node,
      LocationServiceMap.node,
      Permission.node,
      PluginHooks.node,
      PushList.node,
      PushSender.node,
      Reference.node,
      Rpc.node,
      Tool.node,
      Vcs.node,
      VideoGeneration.node,
      Watcher.node,
      WebSearch.node,
      Worktree.node,
      WorktreeStrategies.node,
    ]),
    [
      Location.node.replace(sessionLocationLayer),
      Environment.node.replace(
        makeLocationNode({
          service: Environment.Service,
          layer: Layer.effect(
            Environment.Service,
            Effect.map(ChildProcessSpawner.ChildProcessSpawner, (spawner) => Environment.local(spawner)),
          ),
          deps: [CrossSpawnSpawner.node],
        }),
      ),
      Npm.node.replace(npmLayer),
      Config.node.replace(configLayer),
      Generate.node.replace(generate),
      Permission.node.replace(permission),
      offlineModels,
      ...replacements, memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector ]).pipe(Layer.provideMerge(configLayer))

export const PluginTestLayer = makePluginTestLayer()
