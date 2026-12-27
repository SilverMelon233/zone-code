import { Provider } from "../../provider.js"
import { zonecode } from "../zonecode.js"
export type Settings = Provider.SettingsOf<typeof zonecode, "openai-transcription">
export const model = Provider.entrypoint(zonecode, { api: "openai-transcription" })
