import path from "node:path"
import { ZONECODE_CHANNEL } from "./version"

export function databasePath(data: string) {
  const filename =
    process.env.ZONECODE_DB ??
    (["latest", "dev", "beta", "next", "prod"].includes(ZONECODE_CHANNEL) ||
    process.env.ZONECODE_DISABLE_CHANNEL_DB === "1" ||
    process.env.ZONECODE_DISABLE_CHANNEL_DB === "true"
      ? "zonecode.db"
      : `zonecode-${ZONECODE_CHANNEL.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`)
  return filename === ":memory:" ? filename : path.resolve(data, filename)
}
