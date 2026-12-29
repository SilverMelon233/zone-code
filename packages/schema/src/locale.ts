import { Schema } from "effect"

/** Supported interface and model-prompt locales. */
export const Locale = Schema.Literals(["en", "zh"]).annotate({ identifier: "Locale" })
export type Locale = typeof Locale.Type

export const defaultLocale: Locale = "en"
