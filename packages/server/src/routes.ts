import { Database } from "@zonecode/core/database/database"
import { App } from "@zonecode/core/app"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Node } from "@zonecode/util/effect/app-node"
import { fetchLayer, httpClient, httpFetch } from "@zonecode/util/effect/app-node-platform"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Bus } from "@zonecode/core/bus"
import { EventLogger } from "@zonecode/core/event-logger"
import { FileSystemSearch } from "@zonecode/core/filesystem/search"
import { Credential } from "@zonecode/core/credential"
import { EnvSecret } from "@zonecode/core/env-secret"
import { Config } from "@zonecode/core/config"
import { PermissionSaved } from "@zonecode/core/permission/saved"
import { Project } from "@zonecode/core/project"
import { BlobStore } from "@zonecode/core/blob-store"
import { VideoGeneration } from "@zonecode/core/video-generation"
import { Worktree } from "@zonecode/core/worktree"
import { Session } from "@zonecode/core/session"
import { Instance } from "@zonecode/core/instance/service"
import { SessionAsset } from "@zonecode/core/session/asset"
import { SessionTransfer } from "@zonecode/core/session/transfer"
import { InstructionEntry } from "@zonecode/core/session/instruction-entry"
import { ShellSelect } from "@zonecode/core/shell/select"
import { Job } from "@zonecode/core/job"
import { KV } from "@zonecode/core/kv"
import { Global } from "@zonecode/util/global"
import { FSUtil } from "@zonecode/util/fs-util"
import { InstructionDiscovery } from "@zonecode/core/instruction-discovery"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { LocationActivity } from "@zonecode/core/location-activity"
import { Identity } from "@zonecode/core/machine/identity"
import { Machines } from "@zonecode/core/machine/machines"
import { SessionSearchBuild } from "@zonecode/core/session/search-build"
import { ModelsDev } from "@zonecode/core/models-dev"
import { SessionRestart } from "@zonecode/core/session/execution/restart"
import { SdkPlugins } from "@zonecode/core/plugin/sdk"
import { WellKnown } from "@zonecode/core/wellknown"
import { PushList } from "@zonecode/core/push/list"
import { PushSender } from "@zonecode/core/push/sender"
import { PushWatcher } from "@zonecode/core/push/watcher"
import { Workspace } from "@zonecode/core/workspace"
import { ZoneWorkspace } from "@zonecode/core/workspace/zone"
import { WorkspaceProvider } from "@zonecode/core/workspace/provider"
import { Environments } from "@zonecode/core/environments"
import { WorkspaceConnector } from "@zonecode/core/environment/workspace-connector"
import { Watcher } from "@zonecode/core/filesystem/watcher"
import { FileWatch } from "@zonecode/core/filesystem/file-watch"
import { HttpRouter, UrlParams } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Context, Layer, Option } from "effect"
import { Api } from "./api"
import { ServerAuth } from "./auth"
import { SpaceStore } from "./space-store"
import { CorsConfig } from "./cors"
import { handlers } from "./handlers"
import { MachinesFlag } from "./handlers/machine"
import { authorizationLayer } from "./middleware/authorization"
import { schemaErrorLayer } from "./middleware/schema-error"
import { defectResponseLayer } from "./middleware/defect-response"
import { RemoteAccess } from "./remote-access"
import { layer } from "./location"
import { formLocationLayer } from "./middleware/form-location"
import { sessionLocationLayer } from "./middleware/session-location"
import { ServerInfo } from "./server-info"
import { REDACTED_URL_PARAMS } from "./request-tracing"
import type { EmbeddedRoutesOptions, ServerOptions } from "./options"

const applicationServiceNodes = [
  App.node,
  Global.node,
  FSUtil.node,
  Database.node,
  KV.node,
  Bus.node,
  EventLogger.node,
  httpClient,
  Job.node,
  Project.node,
  Project.sweepNode,
  Worktree.node,
  Session.node,
  Instance.node,
  SessionTransfer.node,
  SessionAsset.node,
  InstructionEntry.node,
  SdkPlugins.node,
  PermissionSaved.node,
  Credential.node,
  EnvSecret.node,
  WellKnown.node,
  SpaceStore.node,
  LocationServiceMap.node,
  LocationActivity.node,
  SessionRestart.node,
  // Read by the blob route.
  BlobStore.node,
  // Started with the server, so its leader election and polling resume jobs even before anyone calls the video API.
  VideoGeneration.node,
  SessionSearchBuild.node,
  Workspace.node,
  // Where the machine file routes find a workspace's files.
  Environments.node,
  // The machine list: where a carrier hands over the workers dialing in from other computers.
  Machines.node,
  MachinesFlag.node,
  // The home's key, which the link's handshake signs with.
  Identity.node,
  FileWatch.node,
  PushList.node,
  PushSender.node,
  PushWatcher.node,
] as const
const applicationServices = LayerNode.group(applicationServiceNodes)

export function createRoutes(
  options: ServerOptions = {},
  serviceURLs: () => ReadonlyArray<string> = () => [],
  overrides: LayerNode.Replacements = [],
) {
  return makeRoutes(options.password ? Option.some(options.password) : Option.none(), options, serviceURLs, overrides)
}

type InstanceNode = LayerNode.Provider<Instance.Service, never, typeof Node.tags.values.global>

/**
 * The routes without a listener: no Basic auth, so the embedder owns access control. A per-Session `Instance`
 * provider goes in `overrides` as `Instance.node.replace(...)`.
 */
export function createEmbeddedRoutes(
  options: EmbeddedRoutesOptions = {},
  overrides: LayerNode.Replacements = [],
  /** @deprecated Pass `Instance.node.replace(instances)` first in `overrides`. Removed in the next minor. */
  instances?: InstanceNode,
) {
  return makeRoutes(
    Option.none(),
    options,
    () => [],
    instances ? [Instance.node.replace(instances), ...overrides] : overrides,
  )
}

function makeRoutes(
  password: Option.Option<string>,
  options: EmbeddedRoutesOptions,
  serviceURLs: () => ReadonlyArray<string>,
  // Runtime-profile replacements (e.g. workerd) applied after the standard set, so later entries win.
  overrides: LayerNode.Replacements,
) {
  const auth = ServerAuth.Config.configLayer({ password })
  const standard: LayerNode.Replacements = [
    Database.node.replace(Database.configured(options.database)),
    WorkspaceConnector.node.replace(Workspace.connectorNode),
    // Every session runs in an agent-backed workspace: the only provider is the zone agent provider.
    WorkspaceProvider.node.replace(WorkspaceProvider.registryNode({ [ZoneWorkspace.providerName]: ZoneWorkspace.provider })),
    Bus.node.replace(Bus.configured({ persist: options.events?.persist })),
    App.node.replace(App.configured(options.app)),
    ModelsDev.node.replace(ModelsDev.configured(options.models)),
    httpFetch.replace(fetchLayer(options.fetch)),
    Watcher.node.replace(Watcher.configured({ enabled: options.fs?.filewatcher })),
    FileWatch.node.replace(FileWatch.configured({ enabled: options.fs?.filewatcher })),
    FileSystemSearch.node.replace(FileSystemSearch.configured({ fff: options.fs?.fff })),
    Global.node.replace(Global.layerWith(options.config?.directory ? { config: options.config.directory } : {})),
    Config.node.replace(
      Config.configured({
        project: options.config?.project,
        claude: options.config?.claude,
        file: options.config?.file,
        content: options.config?.content,
      }),
    ),
    InstructionDiscovery.node.replace(
      InstructionDiscovery.configured({
        project: options.config?.project,
        claude: options.instructions?.claude,
      }),
    ),
    ShellSelect.node.replace(ShellSelect.configured({ gitbash: options.windows?.gitbash })),
  ]
  const build = (overrides: LayerNode.Replacements) =>
    AppNodeBuilder.build(applicationServices, [...standard, ...overrides])
  const serviceLayer = build(overrides)
  return serviceLayer.pipe(
    Layer.flatMap((context) => {
      const services = Layer.succeedContext(context)
      const requestServices = Layer.merge(
        Layer.succeedContext(
          Context.pick(
            Database.Service,
            Credential.Service,
            PermissionSaved.Service,
            Project.Service,
            WellKnown.Service,
          )(context),
        ),
        ServerInfo.layer(serviceURLs, Context.get(context, Global.Service).tmp, options.app),
      )
      return HttpApiBuilder.layer(Api, { openapiPath: "/openapi.json" }).pipe(
        Layer.provide(handlers.pipe(Layer.provide(services), Layer.provide(Layer.succeed(CorsConfig, options)))),
        Layer.provide(formLocationLayer),
        Layer.provide(sessionLocationLayer),
        Layer.provide(layer),
        Layer.provide(authorizationLayer),
        Layer.provide(schemaErrorLayer),
        Layer.provide(auth),
        HttpRouter.provideRequest(requestServices),
        Layer.merge(defectResponseLayer),
        Layer.merge(RemoteAccess.layer.pipe(Layer.provide(auth))),
        Layer.provideMerge(services),
        Layer.provideMerge(
          HttpRouter.layer.pipe(Layer.provide(Layer.succeed(HttpRouter.RouterConfig)({ maxParamLength: 512 }))),
        ),
        // In the built context, so handlers served from it (workerd, embedders) redact credentials in logged URLs.
        Layer.provideMerge(Layer.succeed(UrlParams.CurrentRedactedNames, REDACTED_URL_PARAMS)),
      )
    }),
  )
}

