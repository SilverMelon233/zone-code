import { Option, Schema } from "effect"

declare const ZONECODE_VERSION: string
declare const ZONECODE_CHANNEL: string
declare const ZONECODE_ARTIFACT: string
declare const ZONECODE_RELEASE_HIGHLIGHTS: string

const version = typeof ZONECODE_VERSION === "string" ? ZONECODE_VERSION : "local"
const channel = typeof ZONECODE_CHANNEL === "string" ? ZONECODE_CHANNEL : "local"
const artifact = typeof ZONECODE_ARTIFACT === "string" ? ZONECODE_ARTIFACT : "cli"
// Stable release builds embed the release notes' Highlights; every other build has none.
const highlights =
  typeof ZONECODE_RELEASE_HIGHLIGHTS === "string"
    ? Option.getOrElse(
        Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ title: Schema.String, body: Schema.String }))),
        )(ZONECODE_RELEASE_HIGHLIGHTS),
        () => [],
      )
    : []

export {
  version as ZONECODE_VERSION,
  channel as ZONECODE_CHANNEL,
  artifact as ZONECODE_ARTIFACT,
  highlights as ZONECODE_HIGHLIGHTS,
}
export const ZONECODE_LOCAL = channel === "local"
