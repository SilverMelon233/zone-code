export * as Location from "./location.js"

import { Schema } from "effect"
import { AbsolutePath } from "./schema.js"
import { ProjectID } from "./project-id.js"

/** Internal location ref. Public/API refs always carry `zone`; core tests may omit it for host fixtures. */
export interface Ref extends Schema.Schema.Type<typeof Ref> {}
export const Ref = Schema.Struct({
  zone: Schema.String.annotate({ description: "Zone name, for example zone001." }),
  directory: AbsolutePath.annotate({ description: "Zone root directory, /home/<zone>." }),
}).annotate({ identifier: "Zone.Ref" })

export const PublicRef = Schema.Struct({
  zone: Schema.String.annotate({ description: "Zone name, for example zone001." }),
  directory: AbsolutePath.annotate({ description: "Zone root directory, /home/<zone>." }),
}).annotate({ identifier: "Zone.Ref" })
export interface PublicRef extends Schema.Schema.Type<typeof PublicRef> {}

export class Info extends Schema.Class<Info>("Zone.Info")({
  zone: Schema.String,
  directory: AbsolutePath,
  project: Schema.Struct({
    id: ProjectID,
    directory: AbsolutePath,
    canonical: AbsolutePath,
  }),
}) {}

export const PublicInfo = Schema.Struct({
  zone: Schema.String,
  directory: AbsolutePath,
  project: Info.fields.project,
}).annotate({ identifier: "Zone.Info" })
export interface PublicInfo extends Schema.Schema.Type<typeof PublicInfo> {}

export function response<S extends Schema.Top>(data: S) {
  return Schema.Struct({ zone: PublicRef, data })
}
