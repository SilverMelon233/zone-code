import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { makeArtifact } from "./artifact"
import { makeAutomation } from "./automation"
import { makeBlob } from "./blob"
import { makeEnvSecret } from "./env-secret"
import { makeJob } from "./job"
import { makeMachine, makeMachineLink } from "./machine"
import { makeMediaGet } from "./media"
import { makePush } from "./push"
import { makeSpace } from "./space"

export const ExperimentalHandler = HttpApiBuilder.group(Api, "server.experimental", (handlers) =>
  Effect.gen(function* () {
    const artifact = yield* makeArtifact
    const job = yield* makeJob
    const space = yield* makeSpace
    const mediaGet = yield* makeMediaGet
    const blob = yield* makeBlob
    const automation = yield* makeAutomation
    const machine = yield* makeMachine
    const machineLink = yield* makeMachineLink
    const push = yield* makePush
    const envSecret = yield* makeEnvSecret

    return handlers
      .handleRaw("media.get", (ctx) => mediaGet(ctx.params.hash, ctx.request))
      .handle("blob.list", (ctx) => blob.list(ctx.query))
      .handleRaw("blob.create", (ctx) => blob.create(ctx.query, ctx.request))
      .handle("blob.get", (ctx) => blob.get(ctx.params.blobID))
      .handleRaw("blob.content", (ctx) => blob.content(ctx.params.blobID, ctx.request))
      .handle("blob.update", (ctx) => blob.update(ctx.params.blobID, ctx.payload))
      .handle("blob.remove", (ctx) => blob.remove(ctx.params.blobID))
      .handle("job.list", (ctx) => job.list(ctx.query))
      .handle("job.cancel", (ctx) => job.cancel(ctx.params.id, ctx.query))
      .handleRaw("machine.link", (ctx) => machineLink(ctx.request))
      .handle("machine.list", () => machine.list())
      .handle("machine.add", (ctx) => machine.add(ctx.payload))
      .handle("machine.remove", (ctx) => machine.remove(ctx.params.name))
      .handle("machine.update", (ctx) => machine.update(ctx.params.name, ctx.payload))
      .handle("machine.file.ticket", (ctx) => machine.fileTicket(ctx.query.path))
      .handleRaw("machine.file.read", (ctx) => machine.fileRead(ctx.query.path, ctx.request, ctx.query.ticket))
      .handle("machine.file.list", (ctx) => machine.fileList(ctx.query.path))
      .handle("push.get", () => push.get())
      .handle("push.device.register", (ctx) => push.register(ctx.params.deviceID, ctx.payload))
      .handle("push.device.remove", (ctx) => push.remove(ctx.params.deviceID))
      .handle("push.device.update", (ctx) => push.update(ctx.params.deviceID, ctx.payload))
      .handle("push.device.session.set", (ctx) =>
        push.setDeviceBell(ctx.params.deviceID, ctx.params.sessionID, ctx.payload),
      )
      .handle("push.device.session.remove", (ctx) => push.removeDeviceBell(ctx.params.deviceID, ctx.params.sessionID))
      .handle("push.session.set", (ctx) => push.setSessionBell(ctx.params.sessionID, ctx.payload))
      .handle("push.session.remove", (ctx) => push.removeSessionBell(ctx.params.sessionID))
      .handle("push.settings.set", (ctx) => push.setSettings(ctx.payload))
      .handle("space.write", (ctx) => space.write(ctx.payload.changes))
      .handle("space.sync", (ctx) => space.sync(ctx.payload.spaces))
      .handle("space.subscribe", (ctx) => space.subscribe(ctx.payload))
      .handle("space.unsubscribe", (ctx) => space.unsubscribe(ctx.payload))
      .handle("space.reset", () => space.reset())
      .handle("secret.list", (ctx) => envSecret.list(ctx.query, ctx.request))
      .handle("secret.set", (ctx) => envSecret.set(ctx.payload, ctx.request))
      .handle("secret.remove", (ctx) => envSecret.remove(ctx.query, ctx.request))
      .handle("artifacts.providers", (ctx) => artifact.providers(ctx.query, ctx.request))
      .handle("artifacts.list", (ctx) => artifact.list(ctx.query, ctx.request))
      .handle("artifacts.create", (ctx) => artifact.create(ctx.query, ctx.payload, ctx.request))
      .handle("artifacts.get", (ctx) => artifact.get(ctx.params.artifactID, ctx.query, ctx.request))
      .handle("artifacts.update", (ctx) => artifact.update(ctx.params.artifactID, ctx.query, ctx.payload, ctx.request))
      .handle("artifacts.delete", (ctx) => artifact.remove(ctx.params.artifactID, ctx.query, ctx.request))
      .handleRaw("artifacts.view", (ctx) => artifact.view(ctx.params.artifactID, ctx.query, ctx.request))
      .handle("automation.create", (ctx) => automation.create(ctx.payload))
      .handle("automation.update", (ctx) => automation.update(ctx.params.automationID, ctx.payload))
      .handle("automation.list", (ctx) => automation.list(ctx.query))
      .handle("automation.get", (ctx) => automation.get(ctx.params.automationID))
      .handle("automation.pause", (ctx) => automation.pause(ctx.params.automationID))
      .handle("automation.resume", (ctx) => automation.resume(ctx.params.automationID))
      .handle("automation.run", (ctx) => automation.run(ctx.params.automationID))
      .handle("automation.delete", (ctx) => automation.remove(ctx.params.automationID))
  }),
)
