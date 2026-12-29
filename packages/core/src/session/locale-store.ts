export * as SessionLocaleStore from "./locale-store.js"

import { Locale } from "@zonecode/schema/locale"
import { Option, Schema } from "effect"
import type { SessionSchema } from "./schema.js"

// Stored inside session_v2.metadata so the session locale needs no schema change. Stripped from public metadata.
const metadataKey = "$zonecode_locale"
const decode = Schema.decodeUnknownOption(Locale)

export function read(metadata: SessionSchema.Metadata | null | undefined): Locale | undefined {
  if (!metadata || !Object.hasOwn(metadata, metadataKey)) return undefined
  return Option.getOrUndefined(decode(metadata[metadataKey]))
}

export function strip(metadata: SessionSchema.Metadata | null | undefined): SessionSchema.Metadata | undefined {
  if (!metadata || !Object.hasOwn(metadata, metadataKey)) return metadata ?? undefined
  const rest = Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== metadataKey))
  return Object.keys(rest).length > 0 ? rest : undefined
}

export function write(
  metadata: SessionSchema.Metadata | null | undefined,
  locale: Locale | undefined,
): SessionSchema.Metadata | null {
  const clean = Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => key !== metadataKey))
  const next = locale ? { ...clean, [metadataKey]: locale } : clean
  return Object.keys(next).length > 0 ? next : null
}
