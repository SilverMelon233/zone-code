import { Artifact } from "@zonecode/schema/artifact"
import { Session } from "@zonecode/schema/session"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api"
import {
  ArtifactNotFoundError,
  FileNotFoundError,
  ForbiddenError,
  InvalidRequestError,
  LocationNotFoundError,
  ProviderNotFoundError,
  ServiceUnavailableError,
  SessionNotFoundError,
} from "../errors.js"
import { ZoneQuery, zoneQueryOpenApi, ZoneResponse } from "./query.js"

const EXPERIMENTAL =
  "Experimental: needs experimental.artifacts in the Location's config and may change without notice."

const params = { artifactID: Artifact.ID }

const ListQuery = Schema.Struct({
  ...ZoneQuery.fields,
  sessionID: Schema.optional(Session.ID),
  provider: Schema.optional(Artifact.ProviderID),
})

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.artifacts.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

const commonErrors = [ForbiddenError, LocationNotFoundError, ServiceUnavailableError] as const
const itemErrors = [ArtifactNotFoundError, ...commonErrors] as const

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const ArtifactEndpoints = [
  HttpApiEndpoint.get("artifacts.providers", "/api/experimental/artifacts/providers", {
    query: ZoneQuery,
    success: ZoneResponse(Schema.Array(Artifact.Provider)),
    error: commonErrors,
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(annotations("providers", "List artifact providers", "Return active artifact providers and default.")),
  HttpApiEndpoint.get("artifacts.list", "/api/experimental/artifacts", {
    query: ListQuery,
    success: ZoneResponse(Schema.Array(Artifact.Info)),
    error: [SessionNotFoundError, ...commonErrors],
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(annotations("list", "List artifacts", "List published artifacts, newest update first.")),
  HttpApiEndpoint.post("artifacts.create", "/api/experimental/artifacts", {
    query: ZoneQuery,
    payload: Artifact.CreateInput,
    success: ZoneResponse(Artifact.Info),
    error: [InvalidRequestError, ProviderNotFoundError, SessionNotFoundError, ...commonErrors],
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(
      annotations(
        "create",
        "Create artifact",
        "Publish a new artifact through the selected or default artifact provider.",
      ),
    ),
  HttpApiEndpoint.get("artifacts.get", "/api/experimental/artifacts/:artifactID", {
    params,
    query: ZoneQuery,
    success: ZoneResponse(Artifact.Content),
    error: [ProviderNotFoundError, ...itemErrors],
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(annotations("get", "Read artifact", "Read an artifact's metadata and file contents.")),
  HttpApiEndpoint.patch("artifacts.update", "/api/experimental/artifacts/:artifactID", {
    params,
    query: ZoneQuery,
    payload: Artifact.UpdateInput,
    success: ZoneResponse(Artifact.Info),
    error: [InvalidRequestError, ProviderNotFoundError, SessionNotFoundError, ...itemErrors],
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(annotations("update", "Update artifact", "Replace an artifact's files at the same ID and URL.")),
  HttpApiEndpoint.delete("artifacts.delete", "/api/experimental/artifacts/:artifactID", {
    params,
    query: ZoneQuery,
    success: HttpApiSchema.NoContent,
    error: [ProviderNotFoundError, ...itemErrors],
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(annotations("delete", "Delete artifact", "Remove an artifact and its stored files.")),
  HttpApiEndpoint.get("artifacts.view", "/api/experimental/artifacts/:artifactID/view/*", {
    params,
    query: ZoneQuery,
    success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
    error: [FileNotFoundError, InvalidRequestError, ...itemErrors],
  })
    .annotateMerge(zoneQueryOpenApi)
    .annotateMerge(annotations("view", "View local artifact", "Serve HTML and static files from the local provider.")),
] as const
