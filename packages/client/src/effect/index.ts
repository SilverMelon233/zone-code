// TODO: Keep additional network capabilities inside Schema and Protocol as the client grows; /effect must never import
// Core or Server. Preserve these datatype exports so internal model reorganizations do not require caller migrations.
import type { Effect } from "effect"
import type { ZoneCode } from "./client.js"

export * from "./generated/index"
export { ZoneCode } from "./client.js"
export type {
  AgentApi,
  AppApi,
  CommandApi,
  ConfigApi,
  EventApi,
  IntegrationApi,
  ModelApi,
  PluginApi,
  ProviderApi,
  ReferenceApi,
  RpcApi,
  RpcClient,
  WebSearchApi,
  SessionApi,
  SkillApi,
} from "./api.js"
export { Agent } from "@zonecode/schema/agent"
export { Command } from "@zonecode/schema/command"
export { Config } from "@zonecode/schema/config"
export { Credential } from "@zonecode/schema/credential"
export { Event } from "@zonecode/schema/event"
export { EventLog } from "@zonecode/schema/event-log"
export { FileSystem } from "@zonecode/schema/filesystem"
export { Form } from "@zonecode/schema/form"
export { Integration } from "@zonecode/schema/integration"
export { Location } from "@zonecode/schema/location"
export { Model } from "@zonecode/schema/model"
export { Permission } from "@zonecode/schema/permission"
export { PermissionSaved } from "@zonecode/schema/permission-saved"
export { Project } from "@zonecode/schema/project"
export { Worktree } from "@zonecode/schema/worktree"
export { Vcs } from "@zonecode/schema/vcs"
export { Provider } from "@zonecode/schema/provider"
export { Question } from "@zonecode/schema/question"
export { Reference } from "@zonecode/schema/reference"
export { WebSearch } from "@zonecode/schema/websearch"
export { AbsolutePath, RelativePath } from "@zonecode/schema/schema"
export { Session } from "@zonecode/schema/session"
export { SessionInbox } from "@zonecode/schema/session-inbox"
export { SessionMessage } from "@zonecode/schema/session-message"
export { Skill } from "@zonecode/schema/skill"
export { Prompt } from "@zonecode/schema/prompt"
export { PromptInput } from "@zonecode/schema/prompt-input"
export type { ZoneCodeEvent } from "@zonecode/protocol/groups/event"
export type ZoneCodeClient = Effect.Success<ReturnType<typeof ZoneCode.make>>
