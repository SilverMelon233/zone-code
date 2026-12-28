import { FileSystem } from "@zonecode/core/filesystem";
import { ZoneDaemon } from "@zonecode/core/zone/client";
import { Location } from "@zonecode/core/location";
import { LocationServiceMap } from "@zonecode/core/location-service-map";
import { AbsolutePath } from "@zonecode/core/schema";
import { Session } from "@zonecode/core/session";
import { Workspace } from "@zonecode/core/workspace";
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
            location: { zone: "", directory: AbsolutePath.make(error.directory) },
            message: `Zone not found: ${error.directory}`,
          }),
        ),
    ),
  );
}

export function response<A, E, R>(data: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const location = yield* Location.Service;
    return {
      zone: new Location.Info({
        zone: location.zone,
        directory: location.directory,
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

export class ZoneLocationError extends Schema.TaggedError<ZoneLocationError>()("ZoneLocationError", {
  message: Schema.String,
}) {}

/** Parse the zone a request targets: `zone=<name>` query parameter, or the zone header. */
export function requestZone(request: HttpServerRequest.HttpServerRequest): string | undefined {
  const query = new URL(request.url, "http://localhost").searchParams;
  const raw =
    query.get("zone") ||
    request.headers["x-zonecode-zone"] ||
    undefined;
  if (!raw) return undefined;
  return decode(String(raw)).trim();
}

export function requestRef(
  request: HttpServerRequest.HttpServerRequest,
): Location.Ref {
  const zone = requestZone(request);
  if (!zone)
    throw new LocationNotFoundError({
      location: { zone: "", directory: AbsolutePath.make("/home") },
      message: "A zone is required: pass zone=<name> (or x-zonecode-zone). There is no default zone.",
    });
  return Location.Ref.make({
    zone,
    directory: AbsolutePath.make(`/home/${zone}`),
  });
}

export const layer = Layer.effect(
  LocationMiddleware,
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service;
    const workspaces = yield* Workspace.Service;
    return LocationMiddleware.of((effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const zone = requestZone(request);
        if (!zone)
          return yield* Effect.fail(
            new LocationNotFoundError({
              location: { zone: "", directory: AbsolutePath.make("/home") },
              message: "A zone is required: pass zone=<name> (or x-zonecode-zone). There is no default zone.",
            }),
          );
        const ref = Location.Ref.make({ zone, directory: AbsolutePath.make(`/home/${zone}`) });
        const exists = yield* ZoneDaemon.zones().pipe(
          Effect.map((list) => list.some((item) => item.name === zone)),
          Effect.catch(() => Effect.succeed(false)),
        );
        if (!exists)
          return yield* Effect.fail(
            new LocationNotFoundError({
              location: { zone, directory: AbsolutePath.make(`/home/${zone}`) },
              message: `Zone ${zone} does not exist on this server.`,
            }),
          );
        const workspaceID = Workspace.ID.make(`zone:${ref.zone}`);
        yield* workspaces.create({ id: workspaceID, provider: "zone" }).pipe(
          Effect.catchTag("Workspace.CreateConflict", () =>
            Effect.fail(
              new InvalidRequestError({
                message: `Zone ${ref.zone} is already bound to a different workspace provider`,
                field: "zone",
              }),
            ),
          ),
          Effect.catchTag("WorkspaceDriver.ProviderNotFound", () =>
            Effect.fail(
              new InvalidRequestError({
                message: "The zone workspace provider is not available on this server",
                field: "zone",
              }),
            ),
          ),
          Effect.mapError((error) =>
            error instanceof InvalidRequestError
              ? new LocationNotFoundError({
                  location: { zone: ref.zone, directory: ref.directory },
                  message: error.message,
                })
              : error,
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

function decode(input: string) {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}
