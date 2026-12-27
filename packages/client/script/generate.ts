import { NodeFileSystem } from "@effect/platform-node"
import { compile, emitEffectImported, emitEffectShape, emitPromise, write } from "@zonecode/httpapi-codegen"
import {
  ClientApi,
  clientNamespace,
  deprecatedClientPaths,
  effectOmitEndpoints,
  groupNames,
  promiseOmitEndpoints,
} from "@zonecode/protocol/client"
import { Agent } from "@zonecode/schema/agent"
import { Artifact } from "@zonecode/schema/artifact"
import { Automation } from "@zonecode/schema/automation"
import { BlobStore } from "@zonecode/schema/blob-store"
import { Command } from "@zonecode/schema/command"
import { Config } from "@zonecode/schema/config"
import { Credential } from "@zonecode/schema/credential"
import { EnvSecret } from "@zonecode/schema/env-secret"
import { Event } from "@zonecode/schema/event"
import { EventLog } from "@zonecode/schema/event-log"
import { FileDiff } from "@zonecode/schema/file-diff"
import { FileSystem } from "@zonecode/schema/filesystem"
import { Form } from "@zonecode/schema/form"
import { Generate } from "@zonecode/schema/generate"
import { Instruction } from "@zonecode/schema/instruction"
import { InstructionEntry } from "@zonecode/schema/instruction-entry"
import { Integration } from "@zonecode/schema/integration"
import { Job } from "@zonecode/schema/job"
import { Location } from "@zonecode/schema/location"
import { Mcp } from "@zonecode/schema/mcp"
import { Model } from "@zonecode/schema/model"
import { Money } from "@zonecode/schema/money"
import { Permission } from "@zonecode/schema/permission"
import { PermissionSaved } from "@zonecode/schema/permission-saved"
import { Plugin } from "@zonecode/schema/plugin"
import { Project } from "@zonecode/schema/project"
import { Worktree } from "@zonecode/schema/worktree"
import { AgentAttachment, FileAttachment, Prompt, PromptMention } from "@zonecode/schema/prompt"
import { PromptInput } from "@zonecode/schema/prompt-input"
import { Provider } from "@zonecode/schema/provider"
import { Push } from "@zonecode/schema/push"
import { ConnectTicket } from "@zonecode/schema/connect-ticket"
import { Question } from "@zonecode/schema/question"
import { Reference } from "@zonecode/schema/reference"
import { AbsolutePath, RelativePath } from "@zonecode/schema/schema"
import { Session } from "@zonecode/schema/session"
import { SessionAsset } from "@zonecode/schema/session-asset"
import { SessionContextUsage } from "@zonecode/schema/session-context-usage"
import { SessionMessage } from "@zonecode/schema/session-message"
import { SessionInbox } from "@zonecode/schema/session-inbox"
import { Shell } from "@zonecode/schema/shell"
import { Skill } from "@zonecode/schema/skill"
import { Snapshot } from "@zonecode/schema/snapshot"
import { UsageLimits } from "@zonecode/schema/usage-limits"
import { Vcs } from "@zonecode/schema/vcs"
import { WebSearch } from "@zonecode/schema/websearch"
import { Workspace } from "@zonecode/schema/workspace"
import { Effect, Schema } from "effect"
import { fileURLToPath } from "url"

const promiseContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: promiseOmitEndpoints,
  namespace: clientNamespace,
  aliases: deprecatedClientPaths,
})
const effectContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: effectOmitEndpoints,
  namespace: clientNamespace,
  aliases: deprecatedClientPaths,
})
const effectTypeReferences = [
  ...namespaceTypes("Agent", "@zonecode/schema/agent", Agent),
  ...namespaceTypes("Artifact", "@zonecode/schema/artifact", Artifact),
  ...namespaceTypes("BlobStore", "@zonecode/schema/blob-store", BlobStore),
  ...namespaceTypes("Automation", "@zonecode/schema/automation", Automation),
  ...namespaceTypes("Command", "@zonecode/schema/command", Command),
  ...namespaceTypes("Config", "@zonecode/schema/config", Config),
  ...namespaceTypes("Credential", "@zonecode/schema/credential", Credential),
  ...namespaceTypes("EnvSecret", "@zonecode/schema/env-secret", EnvSecret),
  ...namespaceTypes("Event", "@zonecode/schema/event", Event),
  ...namespaceTypes("EventLog", "@zonecode/schema/event-log", EventLog),
  ...namespaceTypes("FileDiff", "@zonecode/schema/file-diff", FileDiff),
  ...namespaceTypes("FileSystem", "@zonecode/schema/filesystem", FileSystem),
  ...namespaceTypes("Form", "@zonecode/schema/form", Form),
  ...namespaceTypes("Generate", "@zonecode/schema/generate", Generate),
  ...namespaceTypes("Instruction", "@zonecode/schema/instruction", Instruction),
  ...namespaceTypes("InstructionEntry", "@zonecode/schema/instruction-entry", InstructionEntry),
  ...namespaceTypes("Integration", "@zonecode/schema/integration", Integration),
  ...namespaceTypes("Job", "@zonecode/schema/job", Job),
  typeReference("Location.PublicRef", "@zonecode/schema/location", Location.PublicRef),
  typeReference("Location.PublicInfo", "@zonecode/schema/location", Location.PublicInfo),
  ...namespaceTypes("Mcp", "@zonecode/schema/mcp", Mcp),
  ...namespaceTypes("Model", "@zonecode/schema/model", Model),
  ...namespaceTypes("Money", "@zonecode/schema/money", Money),
  ...namespaceTypes("Permission", "@zonecode/schema/permission", Permission),
  ...namespaceTypes("PermissionSaved", "@zonecode/schema/permission-saved", PermissionSaved),
  ...namespaceTypes("Plugin", "@zonecode/schema/plugin", Plugin),
  ...namespaceTypes("Project", "@zonecode/schema/project", Project),
  ...namespaceTypes("Worktree", "@zonecode/schema/worktree", Worktree),
  ...namespaceTypes("PromptInput", "@zonecode/schema/prompt-input", PromptInput),
  ...namespaceTypes("Provider", "@zonecode/schema/provider", Provider),
  ...namespaceTypes("Push", "@zonecode/schema/push", Push),
  ...namespaceTypes("ConnectTicket", "@zonecode/schema/connect-ticket", ConnectTicket),
  ...namespaceTypes("Question", "@zonecode/schema/question", Question),
  ...namespaceTypes("Reference", "@zonecode/schema/reference", Reference),
  ...namespaceTypes("Session", "@zonecode/schema/session", Session),
  ...namespaceTypes("SessionAsset", "@zonecode/schema/session-asset", SessionAsset),
  ...namespaceTypes("SessionContextUsage", "@zonecode/schema/session-context-usage", SessionContextUsage),
  ...namespaceTypes("SessionMessage", "@zonecode/schema/session-message", SessionMessage),
  ...namespaceTypes("SessionInbox", "@zonecode/schema/session-inbox", SessionInbox),
  ...namespaceTypes("Shell", "@zonecode/schema/shell", Shell),
  ...namespaceTypes("Skill", "@zonecode/schema/skill", Skill),
  ...namespaceTypes("Snapshot", "@zonecode/schema/snapshot", Snapshot),
  ...namespaceTypes("UsageLimits", "@zonecode/schema/usage-limits", UsageLimits),
  ...namespaceTypes("Vcs", "@zonecode/schema/vcs", Vcs),
  ...namespaceTypes("WebSearch", "@zonecode/schema/websearch", WebSearch),
  ...namespaceTypes("Workspace", "@zonecode/schema/workspace", Workspace),
  typeReference("Prompt", "@zonecode/schema/prompt", Prompt),
  typeReference("PromptMention", "@zonecode/schema/prompt", PromptMention),
  typeReference("FileAttachment", "@zonecode/schema/prompt", FileAttachment),
  typeReference("AgentAttachment", "@zonecode/schema/prompt", AgentAttachment),
  typeReference("AbsolutePath", "@zonecode/schema/schema", AbsolutePath),
  typeReference("RelativePath", "@zonecode/schema/schema", RelativePath),
]

await Effect.runPromise(
  Effect.all(
    [
      write(
        emitPromise(promiseContract, {
          mutableOutputs: true,
        }),
        fileURLToPath(new URL("../src/promise/generated", import.meta.url)),
      ),
      write(
        emitEffectImported(effectContract, {
          module: "../../contract",
          api: "ClientApi",
          shapeModule: "../api/api.js",
        }),
        fileURLToPath(new URL("../src/effect/generated", import.meta.url)),
      ),
      write(
        emitEffectShape(effectContract, {
          typeReferences: effectTypeReferences,
          outputTypes: {
            "event.subscribe": {
              name: "ZoneCodeEvent",
              import: 'import type { ZoneCodeEvent } from "@zonecode/protocol/groups/event"',
            },
          },
        }),
        fileURLToPath(new URL("../src/effect/api", import.meta.url)),
      ),
    ],
    { concurrency: 3, discard: true },
  ).pipe(Effect.provide(NodeFileSystem.layer)),
)

function namespaceTypes(namespace: string, module: string, values: object) {
  return Object.entries(values).flatMap(([name, schema]) =>
    Schema.isSchema(schema) ? [typeReference(`${namespace}.${name}`, module, schema)] : [],
  )
}

function typeReference(name: string, module: string, schema: Schema.Top) {
  return {
    schema,
    name,
    import: `import type { ${name.split(".")[0]} } from ${JSON.stringify(module)}`,
  }
}
