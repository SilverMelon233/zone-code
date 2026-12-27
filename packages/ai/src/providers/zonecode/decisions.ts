import { Provider } from "../../provider.js"
import { zonecode } from "../zonecode.js"
export type Settings = Provider.SettingsOf<typeof zonecode, "system-one">
export const model = Provider.entrypoint(zonecode, { api: "system-one" })
