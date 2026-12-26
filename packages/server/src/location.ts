import { FileSystem } from "@opencode/core/filesystem";
import { Location } from "@opencode/core/location";
import { LocationServiceMap } from "@opencode/core/location-service-map";
import { AbsolutePath } from "@opencode/core/schema";
import { Session } from "@opencode/core/session";
import {
  LocationNotFoundError,
  InvalidRequestError,
} from "@opencode/protocol/errors";
import { Effect, Layer, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiMiddleware } from "effect/http-api";
import { missingSession } from "./handlers/session-error";

export type LocationServices = Layer.Success<
  ReturnType<(typeof LocationServiceMap.Service)["get"]>
>;

export class LocationMiddleware extends HttpApiMiddleware.Service<
  LocationMiddleware,
  { provides: LocationServices }
>()("@opencode/HttpApiLocation", { error: [LocationNotFoundError] }) {}

export function locationErrors<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.catchIf(
      (error): error is Extract<E, FileSystem.DirectoryNotFoundError> =>
        error instanceof FileSystem.DirectoryNotFoundError,
      (error) =>
        Effect.fail(
          new LocationNotFoundError({
            location: { directory: error.directory },
            message: `Location not found: ${error.directory}`,
          }),
        ),
    ),
  );
}

export function response<A, E, R>(data: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const location = yield* Location.Service;
    return {
      location: new Location.Info({
        directory: location.directory,
        workspaceID: location.workspaceID,
        project: location.project,
      }),
      data: yield* data,
    };
  });
}

const decodeSessionID = Schema.decodeUnknownEffect(Session.ID);

export const sessionInfo = Effect.fnUntraced(function* (
  sessions: Session.Interface,
  sessionID: unknown,
) {
  const id = yield* decodeSessionID(sessionID).pipe(
    Effect.mapError(
      () =>
        new InvalidRequestError({
          message: "Invalid session ID",
          field: "sessionID",
        }),
    ),
  );
  return yield* sessions
    .get(id)
    .pipe(Effect.catchTag("Session.NotFoundError", missingSession));
});

/**
 * Parse the Location a request targets. Host (no workspace / zone) locations are not
 * supported by this server: every location must name a zone workspace, either through
 * `location[workspaceID]` / `x-opencode-workspace` or `location[zone]`, and the
 * directory must stay inside that zone's /home/<zone>.
 */
export class ZoneLocationError extends Schema.TaggedError<ZoneLocationError>()("ZoneLocationError", {
  message: Schema.String,
}) {}

export function zoneOfWorkspaceID(workspaceID: string | undefined) {
  if (!workspaceID || !workspaceID.startsWith("wrk_zone_")) return undefined;
  const zone = workspaceID.slice("wrk_zone_".length);
  return zone.length > 0 ? zone : undefined;
}

export function validateZoneLocation(ref: Location.Ref): Location.Ref | ZoneLocationError {
  const zone = zoneOfWorkspaceID(ref.workspaceID);
  if (!zone) {
    return new ZoneLocationError({
      message:
        "A zone is required: send location[workspaceID]=wrk_zone_<zone> (or location[zone]=<zone>). Host locations are not supported.",
    });
  }
  const home = `/home/${zone}`;
  const directory = ref.directory;
  if (directory !== home && !directory.startsWith(`${home}/`)) {
    return new ZoneLocationError({
      message: `Location directory ${directory} is outside zone ${zone} (${home})`,
    });
  }
  return ref;
}

export function requestRef(
  request: HttpServerRequest.HttpServerRequest,
  fallback = process.cwd(),
): Location.Ref {
  const query = new URL(request.url, "http://localhost").searchParams;
  const header = request.headers["x-opencode-directory"]
    ? decode(request.headers["x-opencode-directory"])
    : undefined;
  const directory = query.get("location[directory]") || header || fallback;
  const zoneParam = query.get("location[zone]") || query.get("zone") || undefined;
  const workspaceHeader = request.headers["x-opencode-workspace"]
    ? decode(request.headers["x-opencode-workspace"])
    : undefined;
  const workspaceRaw =
    query.get("location[workspaceID]") ||
    query.get("workspace") ||
    workspaceHeader ||
    (zoneParam ? `wrk_zone_${zoneParam}` : undefined);
  const workspaceID = workspaceRaw
    ? workspaceRaw.startsWith("wrk_") ? workspaceRaw : `wrk_zone_${workspaceRaw}`
    : undefined;
  return Location.Ref.make({
    directory: AbsolutePath.make(directory),
    ...(workspaceID ? { workspaceID: workspaceID as Location.Ref["workspaceID"] } : {}),
  });
}

function decode(input: string) {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

export const layer = Layer.effect(
  LocationMiddleware,
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service;
    return LocationMiddleware.of((effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const parsed = requestRef(request);
        const ref = validateZoneLocation(parsed);
        if (ref instanceof ZoneLocationError)
          return yield* Effect.fail(
            new LocationNotFoundError({
              location: { directory: parsed.directory },
              message: ref.message,
            }),
          );
        return yield* effect.pipe(
          Effect.provide(locations.get(ref)),
          locationErrors,
        );
      }),
    );
  }),
);
