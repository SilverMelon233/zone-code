import { HttpApiGroup } from "effect/http-api"
import { ArtifactEndpoints } from "./artifact.js"
import { BlobEndpoints } from "./blob.js"
import { AutomationEndpoints } from "./automation.js"
import { EnvSecretEndpoints } from "./env-secret.js"
import { JobEndpoints } from "./job.js"
import { MachineEndpoints } from "./machine.js"
import { SpaceEndpoints } from "./space.js"
import { MediaGetEndpoint } from "./media.js"
import { PushEndpoints } from "./push.js"

/** `server.experimental`: routes under /api/experimental, without compatibility guarantees. */
export const ExperimentalGroup = HttpApiGroup.make("server.experimental").add(
  MediaGetEndpoint,
  ...BlobEndpoints,
  ...AutomationEndpoints,
  ...ArtifactEndpoints,
  ...EnvSecretEndpoints,
  ...JobEndpoints,
  ...MachineEndpoints,
  ...PushEndpoints,
  ...SpaceEndpoints,
)
