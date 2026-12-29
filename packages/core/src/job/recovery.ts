import { Agent } from "@zonecode/schema/agent"
import { VideoID } from "@zonecode/schema/generate"
import { ShellPersistent } from "@zonecode/schema/shell-persistent"
import { Tool } from "@zonecode/schema/tool"
import { Schema } from "effect"
import { Environment } from "../environment/index.js"
import { SessionMessage } from "../session/message.js"
import { SessionSchema } from "../session/schema.js"

const Shell = Schema.Struct({
  kind: Schema.Literal("shell"),
  sessionID: SessionSchema.ID,
  shellID: Schema.String,
  command: Schema.String,
  ...ShellPersistent.fields,
})
const Image = Schema.Struct({
  kind: Schema.Literal("image"),
  sessionID: SessionSchema.ID,
  path: Schema.String,
  model: Schema.String,
})
const Video = Schema.Struct({
  kind: Schema.Literal("video"),
  sessionID: SessionSchema.ID,
  path: Schema.String,
})
export const OutstandingItem = Schema.Union([Shell, Image, Video])
export type OutstandingItem = typeof OutstandingItem.Type

export const RecoverySchema = Schema.Union([
  Shell,
  Image,
  Schema.Struct({
    ...Video.fields,
    videoID: VideoID,
    target: Schema.optionalKey(
      Schema.Struct({
        base: Environment.Place,
        cwd: Schema.optionalKey(Environment.Place),
        agent: Schema.optionalKey(Agent.ID),
        messageID: SessionMessage.ID,
        callID: Tool.CallID,
        authorizedExternal: Schema.Array(Schema.String),
      }),
    ),
  }),
])

export type Recovery = typeof RecoverySchema.Type
