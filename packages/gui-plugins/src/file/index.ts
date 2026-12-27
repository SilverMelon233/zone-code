import { builtinCatalog } from "@zonecode/plugin/gui/builtin"
import { Plugin, Store } from "@zonecode/plugin/gui"
import { OpenAppPreferences } from "./apps"
import en from "./i18n/en"

export default Plugin.define({
  stores: {
    // The open-in-app choice. Only the desktop reads it.
    app: Store.global(OpenAppPreferences, { app: "finder" }, "open.app"),
  },
  i18n: builtinCatalog({
    en,
    zh: () => import("./i18n/zh"),
  }),
})
