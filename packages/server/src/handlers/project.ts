import { Project } from "@zonecode/core/project"
import { ZoneDaemon } from "@zonecode/core/zone/client"
import { AbsolutePath } from "@zonecode/core/schema"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { ProjectNotFoundError } from "@zonecode/protocol/errors"

export const ProjectHandler = HttpApiBuilder.group(Api, "server.project", (handlers) =>
  handlers
    .handle(
      "project.list",
      (ctx) =>
        Effect.gen(function* () {
          const zones = yield* ZoneDaemon.zones().pipe(Effect.orElseSucceed(() => []))
          // Only zones are projects: zonecode's own filesystem (the control plane's home and config)
          // never appears as one. Register a project row for every zone so the zone list and the
          // project (区域) list always agree, even for zones no session has opened yet.
          const known = yield* Project.Service.use((project) => project.list(ctx.query))
          const knownHomes = new Set<string>(known.map((project) => project.canonical))
          yield* Effect.forEach(
            zones,
            (zone) => {
              if (knownHomes.has(zone.home)) return Effect.void
              return Project.Service.use((project) =>
                project.resolve(AbsolutePath.make(zone.home), {
                  local: false,
                  workspaceID: zone.workspaceID as never,
                }),
              ).pipe(Effect.ignore)
            },
            { concurrency: 8, discard: true },
          )
          const projects = yield* Project.Service.use((project) => project.list(ctx.query))
          const homes = new Set(zones.map((zone) => zone.home))
          return projects.filter((project) => homes.has(project.canonical))
        }),
    )
    .handle("project.update", (ctx) =>
      Project.Service.use((project) =>
        project.update({ ...ctx.payload, projectID: ctx.params.projectID }).pipe(
          Effect.mapError(
            () =>
              new ProjectNotFoundError({
                projectID: ctx.params.projectID,
                message: `Project not found: ${ctx.params.projectID}`,
              }),
          ),
        ),
      ),
    ),
)
