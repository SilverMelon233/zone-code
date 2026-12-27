import { FileSystem } from "@zonecode/core/filesystem";
import { ZoneDaemon } from "@zonecode/core/zone/client";
import { Location } from "@zonecode/core/location";
import { LocationServiceMap } from "@zonecode/core/location-service-map";
import { AbsolutePath } from "@zonecode/core/schema";
import { Session } from "@zonecode/core/session";
import {
  LocationNotFoundError,
  InvalidRequestError,
} from "@zonecode/protocol/errors";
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
>()("@zonecode/HttpApiLocation", { error: [LocationNotFoundError] }) {}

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
 * `location[workspaceID]` / `x-zonecode-workspace` or `location[zone]`, and the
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

/**
 * Every location must name a workspace (`wrk_...`). The workspace's provider (for example a
 * zone agent) owns the root directory and confines operations to it; this only checks that a
 * workspace was named. Host (no workspace) locations are not supported by this server.
 */
/**
 * On a zone-only server a location without a workspace is resolved from its directory when
 * the directory is a zone home (`/home/<zone>`), or to the first zone zone-daemon serves.
 * The frontend only knows directories, so this is what makes it work without a workspace picker.
 */
export function inferZoneFromDirectory(directory: string | undefined): { zone: string; home: string } | undefined {
  if (!directory) return undefined
  const normalized = directory.replace(/\/+$/, "") || "/"
  const match = /^\/home\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\/|$)/.exec(normalized)
  if (match) return { zone: match[1]!, home: `/home/${match[1]!}` }
  return undefined
}

export function validateZoneLocation(ref: Location.Ref): Location.Ref | ZoneLocationError {
  if (ref.workspaceID) return ref
  const inferred = inferZoneFromDirectory(ref.directory)
  if (inferred) {
    return Location.Ref.make({
      directory: ref.directory,
      workspaceID: `wrk_zone_${inferred.zone}` as Location.Ref["workspaceID"],
    })
  }
  return new ZoneLocationError({
    message:
      "A workspace is required: send location[workspaceID]=wrk_zone_<zone> (or location[zone]=<zone>). Host locations are not supported.",
  });
}

/** Resolves a location against zone-daemon: infers the zone from the directory, or picks the first zone. */
export function resolveZoneLocation(
  ref: Location.Ref,
  options?: { readonly requireKnownZone?: boolean },
): Effect.Effect<Location.Ref, ZoneLocationError> {
  const checkKnown = (zone: string, resolved: Location.Ref): Effect.Effect<Location.Ref, ZoneLocationError> =>
    options?.requireKnownZone
      ? ZoneDaemon.zones().pipe(
          Effect.mapError(
            () => new ZoneLocationError({ message: `Zone ${zone} is not available: zone-daemon is not reachable.` }),
          ),
          Effect.flatMap((list) =>
            list.some((item) => item.name === zone)
              ? Effect.succeed(resolved)
              : Effect.fail(new ZoneLocationError({ message: `Zone ${zone} does not exist on this server.` })),
          ),
        )
      : Effect.succeed(resolved)
  if (ref.workspaceID) {
    const zone = zoneOfWorkspaceID(ref.workspaceID)
    return zone ? checkKnown(zone, ref) : options?.requireKnownZone
      ? Effect.fail(new ZoneLocationError({ message: `Not a zone workspace: ${ref.workspaceID}` }))
      : Effect.succeed(ref)
  }
  const inferred = inferZoneFromDirectory(ref.directory)
  if (inferred)
    return checkKnown(
      inferred.zone,
      Location.Ref.make({
        directory: ref.directory,
        workspaceID: `wrk_zone_${inferred.zone}` as Location.Ref["workspaceID"],
      }),
    )
  // `/` is the marker LocationMiddleware uses for "no location requested": resolve to the first zone.
  // Any other directory outside /home/<zone> belongs to zonecode's own filesystem, which is never a project.
  if (ref.directory && ref.directory !== "/")
    return Effect.fail(
      new ZoneLocationError({
        message: `Not a zone location: ${ref.directory}. Only /home/<zone> workspaces are projects.`,
      }),
    )
  return ZoneDaemon.zones().pipe(
    Effect.mapError(
      () =>
        new ZoneLocationError({
          message: "No zone is available: zone-daemon is not reachable.",
        }),
    ),
    Effect.flatMap((list) => {
      const first = list[0]
      if (!first)
        return Effect.fail(
          new ZoneLocationError({ message: "No zone is available on this server." }),
        )
      return Effect.succeed(
        Location.Ref.make({
          directory: AbsolutePath.make(first.home),
          workspaceID: first.workspaceID as Location.Ref["workspaceID"],
        }),
      )
    }),
  )
}

export function requestRef(
  request: HttpServerRequest.HttpServerRequest,
  fallback = process.cwd(),
): Location.Ref {
  const query = new URL(request.url, "http://localhost").searchParams;
  const header = request.headers["x-zonecode-directory"]
    ? decode(request.headers["x-zonecode-directory"])
    : undefined;
  const directory = query.get("location[directory]") || header || fallback;
  const zoneParam = query.get("location[zone]") || query.get("zone") || undefined;
  const workspaceHeader = request.headers["x-zonecode-workspace"]
    ? decode(request.headers["x-zonecode-workspace"])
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

function hasLocationTarget(request: HttpServerRequest.HttpServerRequest) {
  const query = new URL(request.url, "http://localhost").searchParams;
  return Boolean(
    query.get("location[directory]") ||
      query.get("location[workspaceID]") ||
      query.get("location[zone]") ||
      query.get("zone") ||
      request.headers["x-zonecode-directory"] ||
      request.headers["x-zonecode-workspace"],
  );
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
        // Every location exposed to clients must belong to an existing zone: zonecode's own
        // filesystem (the control plane's /root, /home/zonecode, the config dir) is never a project.
        // A request without any location target gets the server's default zone.
        const target = hasLocationTarget(request)
          ? parsed
          : Location.Ref.make({ directory: AbsolutePath.make("/") });
        const ref = yield* resolveZoneLocation(target, { requireKnownZone: true }).pipe(
          Effect.catchTag("ZoneLocationError", (error) =>
            Effect.fail(
              new LocationNotFoundError({
                location: { directory: parsed.directory },
                message: error.message,
              }),
            ),
          ),
        );
        return yield* effect.pipe(
          Effect.provide(locations.get(ref)),
          locationErrors,
        );
      }),
    );
  }),
);
