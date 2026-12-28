import fs from "node:fs"
import { installFakeZoneDaemon, registerTestZone } from "./fixture/fake-zone-daemon"

// Every server test talks to zone-daemon over HTTP; point the global config at the in-process fake.
const daemon = installFakeZoneDaemon()
// A stable default zone for tests that do not create their own temporary zone home.
fs.mkdirSync("/home/zone001", { recursive: true })
registerTestZone("zone001")
process.once("exit", () => daemon.stop())
