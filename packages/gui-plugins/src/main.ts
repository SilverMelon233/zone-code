import { compose } from "@zonecode/plugin/gui/host"
import context from "./context"
import btw from "./btw"
import debug from "./debug"
import file from "./file"
import details from "./details"
import updater from "./updater"
import microsoftOffice from "./microsoft-office"
import sources from "./sources"
import goal from "./goal"
import mcpApp from "./mcp-app"

/** Built-in plugins with their main entries, by id. Lists every built-in so their ids stay reserved. */
export const builtins = compose({
  context,
  btw,
  debug: { ...debug, mainEntry: () => import("./debug/main") },
  file,
  details,
  updater: { ...updater, mainEntry: () => import("./updater/main") },
  "microsoft-office": microsoftOffice,
  sources,
  goal,
  "mcp-app": mcpApp,
})
