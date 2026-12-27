import { Project } from "@zonecode/core/project"
import { ZoneDaemon } from "@zonecode/core/zone/client"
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
          const projects = yield* Project.Service.use((project) => project.list(ctx.query))
          // Only zones are projects: zonecode's own filesystem (the control plane's home and config)
          // never appears as one.
          const zones = yield* ZoneDaemon.zones().pipe(Effect.orElseSucceed(() => []))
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
