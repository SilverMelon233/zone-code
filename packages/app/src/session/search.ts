import { parseSessionID } from "@zonecode/util/session-mention"

export function looksLikeSessionID(value: string) {
  return parseSessionID(value) !== undefined
}
