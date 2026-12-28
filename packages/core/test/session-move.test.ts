import type { FileSystem } from "@zonecode/core/filesystem"
import { describe, expect } from "bun:test"
import path from "path"
import { chmod, mkdir, readdir, rm, symlink } from "fs/promises"
import { Cause, Context, Deferred, Duration, Effect, Exit, Fiber, Layer, LayerMap, Queue } from "effect"
import { Worktree } from "@zonecode/schema/worktree"
import { Bus } from "@zonecode/core/bus"
import { Config } from "@zonecode/core/config"
import { Database } from "@zonecode/core/database/database"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Instance } from "@zonecode/core/instance"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { makeLocationServiceMap } from "./fixture/location-service-map"
import type { LocationServices } from "@zonecode/core/location-services"
import { Project } from "@zonecode/core/project"
import { AbsolutePath } from "@zonecode/core/schema"
import { Session } from "@zonecode/core/session"
import { SessionEvent } from "@zonecode/core/session/event"
import { SessionExecution } from "@zonecode/core/session/execution"
import { SessionMessage } from "@zonecode/core/session/message"
import { SessionModelTransport } from "@zonecode/core/session/model-transport"
import { SessionMove } from "@zonecode/core/session/move"
import { SessionProjector } from "@zonecode/core/session/projector"
import { SessionRunner } from "@zonecode/core/session/runner/index"
import { SessionStore } from "@zonecode/core/session/store"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { makeGlobalNode } from "@zonecode/util/effect/app-node"
import { Global } from "@zonecode/util/global"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import fs from "fs/promises"

const ensureZoneHome = () => Effect.promise(() => fs.mkdir("/home/movetest", { recursive: true }))
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"
import { memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector } from "./fixture/location"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [Project.node.replace(globalProjectNode), SessionExecution.node.replace(SessionExecution.noopLayer), offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
)
const itWithActiveExecution = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionProjector.node,
      SessionStore.node,
      SessionExecution.node,
      Session.node,
    ]),
    [
      Project.node.replace(globalProjectNode),
      LocationServiceMap.node.replace(
        Layer.effect(
          LocationServiceMap.Service,
          makeLocationServiceMap(
            (ref: Location.Ref) =>
              Layer.merge(
                LayerNode.compile(Location.boundNode(ref), {
                  replacements: [Project.node.replace(globalProjectNode), offlineModels, localWorkspaceConnector],
                }),
                Layer.succeed(SessionRunner.Service, { drain: () => Effect.never }),
              ) as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
          ),
        ),
      ), memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
)
const unavailableLocations = Layer.effect(
  LocationServiceMap.Service,
  makeLocationServiceMap(
    () =>
      Layer.effectDiscard(Effect.die(new Error("broken location"))) as unknown as Layer.Layer<
        LocationServices,
        FileSystem.DirectoryNotFoundError
      >,
  ),
)
const itWithUnavailableDestination = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [
      Project.node.replace(globalProjectNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
      LocationServiceMap.node.replace(unavailableLocations), memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
)
const itWithExecution = testEffect(
  AppNodeBuilder.build(LayerNode.group([Session.node, SessionExecution.node]), [
    Global.node.replace(tempGlobalLayer),
    offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
)
const closedTransports: Session.ID[] = []
const itWithModelTransport = testEffect(
  AppNodeBuilder.build(LayerNode.group([Session.node, SessionExecution.node]), [
    Global.node.replace(tempGlobalLayer),
    SessionExecution.node.replace(SessionExecution.noopLayer),
    SessionModelTransport.node.replace(
      Layer.succeed(
        SessionModelTransport.Service,
        SessionModelTransport.Service.of({
          context: () => Context.empty(),
          close: (sessionID) => Effect.sync(() => void closedTransports.push(sessionID)),
          closeAll: Effect.void,
        }),
      ),
    ),
    offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
)
// Windows does not enforce POSIX mode bits, and root can traverse mode-000 directories.
const itWithPermissions =
  process.platform === "win32" || process.getuid?.() === 0 ? itWithExecution.live.skip : itWithExecution.live
const itWithInstance = testEffect(Layer.empty)
const sourceProbe = (options: { execution?: boolean } = {}) =>
  Effect.gen(function* () {
    const home = "/home/movetest"
    const source = AbsolutePath.make(home)
    const destination = AbsolutePath.make(path.join(home, "dest"))
    yield* Effect.promise(async () => {
      await fs.rm(home, { recursive: true, force: true })
      await fs.mkdir(source, { recursive: true })
      await fs.mkdir(destination, { recursive: true })
    })
    const probes = yield* Queue.unbounded<Deferred.Deferred<void>>()
    const context = yield* Layer.build(
      AppNodeBuilder.build(LayerNode.group([Session.node, Bus.node, SessionExecution.node]), [
        Global.node.replace(tempGlobalLayer),
        ...(options.execution ? [] : [SessionExecution.node.replace(SessionExecution.noopLayer)]),
        offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector,
        Instance.node.replace(
          makeGlobalNode({
            service: Instance.Service,
            deps: [LocationServiceMap.node],
            layer: Layer.effect(
              Instance.Service,
              Effect.gen(function* () {
                const locations = yield* LocationServiceMap.Service
                return Instance.Service.of({
                  provide: (session) => (effect) =>
                    Effect.gen(function* () {
                      if (session.zone.directory === source) {
                        const release = yield* Deferred.make<void>()
                        yield* Queue.offer(probes, release)
                        yield* Deferred.await(release)
                      }
                      return yield* effect.pipe(Effect.provide(locations.get(session.zone)))
                    }),
                })
              }),
            ),
          }),
        ), memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
    )
    const bus = Context.get(context, Bus.Service)
    const atSource = (session: Session.Info) =>
      bus.publish(SessionEvent.Moved, {
        sessionID: session.id,
        zone: Location.Ref.make({ zone: "movetest", directory: source }),
        projectID: session.projectID,
      })
    return {
      source,
      destination,
      probes,
      atSource,
      session: Context.get(context, Session.Service),
      bus,
      execution: Context.get(context, SessionExecution.Service),
    }
  })

describe("Session.move", () => {
  itWithInstance.live("moves through the bound service without depending on the Session facade", () =>
    Effect.gen(function* () {
      const directory = AbsolutePath.make("/home/movetest")
      yield* Effect.promise(() => fs.mkdir("/home/movetest", { recursive: true }))
      const context = yield* Layer.build(
        AppNodeBuilder.build(LayerNode.group([SessionMove.node, SessionStore.node, Bus.node, Project.node]), [
          Global.node.replace(tempGlobalLayer),
          Project.node.replace(globalProjectNode),
          SessionExecution.node.replace(SessionExecution.noopLayer),
          offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
      )
      const moves = Context.get(context, SessionMove.Service)
      const store = Context.get(context, SessionStore.Service)
      const bus = Context.get(context, Bus.Service)
      const projects = Context.get(context, Project.Service)
      const sessionID = Session.ID.create()

      // Call outside the construction context: the service owns all of its dependencies.
      expect(yield* moves.move({ sessionID, directory }).pipe(Effect.flip)).toEqual(
        new Session.NotFoundError({ sessionID }),
      )
      yield* projects.resolve(directory)
      yield* bus.publish(SessionEvent.Created, {
        sessionID,
        slug: "move-service",
        version: "test",
        projectID: Project.ID.global,
        zone: Location.Ref.make({ zone: "movetest", directory: AbsolutePath.make("/home/movetest") }),
      })
      yield* moves.move({ sessionID, directory })
      expect(yield* store.get(sessionID)).toMatchObject({
        zone: { zone: "movetest", directory },
        projectID: Project.ID.global,
      })
    }),
  )

  itWithInstance.live("delegates to the provided move service", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = AbsolutePath.make(tmp.path)
      const rejection = new Session.DestinationUnavailableError({ directory })
      const context = yield* Layer.build(
        AppNodeBuilder.build(Session.node, [
          Global.node.replace(tempGlobalLayer),
          Project.node.replace(globalProjectNode),
          SessionExecution.node.replace(SessionExecution.noopLayer),
          SessionMove.node.replace(Layer.succeed(SessionMove.Service, { move: () => Effect.fail(rejection) })),
          offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
      )
      const sessions = Context.get(context, Session.Service)
      const created = yield* sessions.create({ zone: "movetest" })

      expect(yield* sessions.move({ sessionID: created.id, directory }).pipe(Effect.flip)).toBe(rejection)
      expect(yield* sessions.inbox(created.id)).toEqual([])
    }),
  )

  for (const broken of [false, true]) {
    itWithExecution.live(
      `moves an idle session from ${broken ? "broken" : "healthy"} source configuration`,
      () =>
        Effect.gen(function* () {
          const source = AbsolutePath.make("/home/movetest/source")
          const destination = AbsolutePath.make("/home/movetest/destination")
          yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
          yield* Effect.promise(() => Promise.all([mkdir(source), mkdir(destination)]))
          if (broken)
            yield* Effect.promise(() =>
              Bun.write(path.join(source, "zonecode.json"), JSON.stringify({ instructions: ["{file:.}"] })),
            )
          const session = yield* Session.Service
          const execution = yield* SessionExecution.Service
          const created = yield* session.create({ zone: "movetest" })

          yield* session.move({ sessionID: created.id, directory: destination })
          yield* execution.awaitIdle(created.id)

          expect((yield* session.get(created.id)).zone.directory).toBe(destination)
          expect(yield* session.inbox(created.id)).toEqual([])
        }),
      { timeout: 15_000 },
    )
  }

  itWithModelTransport.live(
    "closes the model transport when applying an idle move",
    () =>
      Effect.gen(function* () {
        const source = AbsolutePath.make("/home/movetest/source")
        const destination = AbsolutePath.make("/home/movetest/destination")
        yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
        yield* Effect.promise(() => Promise.all([mkdir(source), mkdir(destination)]))
        const session = yield* Session.Service
        const created = yield* session.create({ zone: "movetest" })
        closedTransports.length = 0

        yield* session.move({ sessionID: created.id, directory: destination })

        expect((yield* session.get(created.id)).zone.directory).toBe(destination)
        expect(closedTransports).toEqual([created.id])
      }),
    { timeout: 15_000 },
  )

  itWithPermissions(
    "recovers an idle session from an unreadable source directory",
    () =>
      Effect.gen(function* () {
        const source = AbsolutePath.make("/home/movetest/source")
        const destination = AbsolutePath.make("/home/movetest/destination")
        yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
        yield* Effect.promise(() => Promise.all([mkdir(source), mkdir(destination)]))
        const session = yield* Session.Service
        const execution = yield* SessionExecution.Service
        const created = yield* session.create({ zone: "movetest" })
        yield* Effect.addFinalizer(() => Effect.promise(() => chmod(source, 0o755)))
        yield* Effect.promise(() => chmod(source, 0o000))
        expect(
          yield* Effect.promise(() =>
            readdir(source).then(
              () => false,
              () => true,
            ),
          ),
        ).toBe(true)

        yield* session.move({ sessionID: created.id, directory: destination })
        yield* execution.awaitIdle(created.id)

        expect((yield* session.get(created.id)).zone.directory).toBe(destination)
        expect(yield* session.inbox(created.id)).toEqual([])
      }),
    { timeout: 15_000 },
  )

  for (const broken of [false, true]) {
    itWithInstance.live(
      `moves an idle session directly with a ${broken ? "broken" : "healthy"} discovery-disabled selected instance`,
      () =>
        Effect.gen(function* () {
          const source = Location.Ref.make({ zone: "movetest", directory: AbsolutePath.make("/home/movetest") })
          const destination = AbsolutePath.make("/home/movetest/destination")
          yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
          yield* Effect.promise(() => mkdir(destination))
          const config = JSON.stringify({ instructions: ["{file:.}"] })
          if (!broken) yield* Effect.promise(() => Bun.write(path.join(source.directory, "zonecode.json"), config))
          const selectedID = Session.ID.create()
          const replacements: LayerNode.Replacements = [
            Global.node.replace(tempGlobalLayer),
            SessionExecution.node.replace(SessionExecution.noopLayer),
            offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector,
            Instance.node.replace(
              makeGlobalNode({
                service: Instance.Service,
                deps: [LocationServiceMap.node],
                layer: Layer.effect(
                  Instance.Service,
                  Effect.gen(function* () {
                    const locations = yield* LocationServiceMap.Service
                    const privateInstances = yield* LayerMap.make(
                      () =>
                        Instance.layer(source, {
                          discovery: false,
                          replacements: [
                            ...bindings,
                            ...(broken
                              ? [Config.node.replace(Layer.effect(Config.Service, Effect.die("broken config")))]
                              : []),
                          ],
                        }),
                      { idleTimeToLive: Duration.infinity },
                    )
                    const selector = Instance.Service.of({
                      provide: (session) =>
                        Effect.provide(
                          session.id === selectedID && session.zone.directory === source.directory
                            ? privateInstances.get(session.id)
                            : locations.get(session.zone),
                        ),
                    })
                    const bindings: LayerNode.Replacements = [
                      ...replacements,
                      Instance.node.replace(Layer.succeed(Instance.Service, selector)),
                      LocationServiceMap.node.replace(Layer.succeed(LocationServiceMap.Service, locations)),
                    ]
                    return selector
                  }),
                ),
              }),
            ),
          ]
          const context = yield* Layer.build(AppNodeBuilder.build(Session.node, replacements))
          const session = Context.get(context, Session.Service)
          const created = yield* session.create({ id: selectedID, zone: "movetest" })
          const pending = yield* session.synthetic({
            sessionID: created.id,
            text: "Keep pending",
            delivery: "queue",
            resume: false,
          })

          yield* session.move({ sessionID: created.id, directory: destination, delivery: "queue" })

          expect((yield* session.get(created.id)).zone.directory).toBe(destination)
          expect(yield* session.inbox(created.id)).toEqual([pending])
        }),
      { timeout: 15_000 },
    )
  }

  for (const interrupt of ["source", "caller"] as const) {
    itWithInstance.live(`does not recover or enqueue a move when the ${interrupt} interrupts the probe`, () =>
      Effect.gen(function* () {
        const fixture = yield* sourceProbe()
        const created = yield* fixture.session.create({ zone: "movetest" })
        yield* fixture.atSource(created)
        const pending = yield* fixture.session.synthetic({ sessionID: created.id, text: "Keep pending", resume: false })
        const moving = yield* fixture.session
          .move({ sessionID: created.id, directory: fixture.destination })
          .pipe(Effect.forkScoped)
        const release = yield* Queue.take(fixture.probes)

        if (interrupt === "source") yield* Deferred.interrupt(release)
        if (interrupt === "caller") yield* Fiber.interrupt(moving)
        const exit = yield* Fiber.await(moving)

        expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
        expect((yield* fixture.session.get(created.id)).zone.directory).toBe(fixture.source)
        expect(yield* fixture.session.inbox(created.id)).toEqual([pending])
      }).pipe(Effect.timeout("5 seconds")),
    )
  }

  itWithInstance.live("does not recover if execution starts during the source probe", () =>
    Effect.gen(function* () {
      const fixture = yield* sourceProbe({ execution: true })
      const created = yield* fixture.session.create({ zone: "movetest" })
      yield* fixture.atSource(created)
      const moving = yield* fixture.session
        .move({ sessionID: created.id, directory: fixture.destination })
        .pipe(Effect.forkScoped)
      const release = yield* Queue.take(fixture.probes)

      yield* fixture.execution.wake(created.id)
      // The real coordinator now owns execution; its separate instance acquisition stays suspended.
      yield* Queue.take(fixture.probes)
      expect(yield* fixture.execution.isActive(created.id)).toBe(true)
      yield* Deferred.die(release, new Error("source unavailable"))
      yield* Fiber.join(moving)

      expect((yield* fixture.session.get(created.id)).zone.directory).toBe(fixture.source)
      expect(yield* fixture.session.inbox(created.id)).toMatchObject([{ type: "move", delivery: "steer" }])
      expect(yield* fixture.execution.isActive(created.id)).toBe(true)
      yield* fixture.execution.interrupt(created.id)
      yield* fixture.execution.awaitIdle(created.id)
    }).pipe(Effect.timeout("5 seconds")),
  )

  itWithInstance.live(
    "recovers a missing source without initializing its instance and rejects a workspace change",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sourceProbe()
        const created = yield* fixture.session.create({
          zone: "movetest",
        })
        yield* fixture.atSource(created)
        yield* Effect.promise(() => rm(fixture.source, { recursive: true }))

        expect(
          yield* fixture.session
            .move({ sessionID: created.id, directory: fixture.destination, zone: "other" })
            .pipe(Effect.flip),
        ).toMatchObject({ _tag: "Session.DestinationUnavailableError" })
        expect((yield* fixture.session.get(created.id)).zone).toEqual(
          Location.Ref.make({ zone: "movetest", directory: fixture.source }),
        )
        expect(yield* fixture.session.inbox(created.id)).toEqual([])
        expect(yield* Queue.size(fixture.probes)).toBe(0)
      }).pipe(Effect.timeout("5 seconds")),
  )

  for (const changed of ["directory"] as const) {
    itWithInstance.live(`allows inbox cancellation during a source probe and rejects stale ${changed} recovery`, () =>
      Effect.gen(function* () {
        const fixture = yield* sourceProbe()
        const created = yield* fixture.session.create({ zone: "movetest" })
        yield* fixture.atSource(created)
        const pending = yield* fixture.session.synthetic({
          sessionID: created.id,
          text: "Cancel pending",
          resume: false,
        })
        const moving = yield* fixture.session
          .move({ sessionID: created.id, directory: fixture.destination })
          .pipe(Effect.exit, Effect.forkScoped)
        const release = yield* Queue.take(fixture.probes)

        yield* fixture.session.cancelInbox({ sessionID: created.id, inboxID: pending.id }).pipe(
          Effect.timeout("2 seconds"),
          Effect.onError(() => Deferred.interrupt(release)),
        )
        expect(yield* fixture.session.inbox(created.id)).toEqual([])
        expect(moving.pollUnsafe()).toBeUndefined()
        const location = Location.Ref.make({ zone: "movetest", directory: changed === "directory" ? fixture.destination : fixture.source })
        yield* fixture.bus.publish(SessionEvent.Moved, {
          sessionID: created.id,
          zone: location,
          projectID: created.projectID,
        })
        yield* Deferred.die(release, new Error("source unavailable"))
        expect(Exit.isSuccess(yield* Fiber.join(moving))).toBe(true)

        expect((yield* fixture.session.get(created.id)).zone).toEqual(location)
        expect(yield* fixture.session.inbox(created.id)).toMatchObject([
          { type: "move", payload: { zone: location } },
        ])
      }).pipe(Effect.timeout("5 seconds")),
    )
  }

  itWithUnavailableDestination.effect("rejects an unavailable destination before admitting the move", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const source = AbsolutePath.make("/home/movetest/source")
          const destination = AbsolutePath.make("/home/movetest/destination")
          yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
          yield* Effect.promise(() => Promise.all([mkdir(source), mkdir(destination)]))
          const created = yield* session.create({ zone: "movetest" })
          yield* (yield* Bus.Service).publish(SessionEvent.Moved, {
            sessionID: created.id,
            zone: Location.Ref.make({ zone: "movetest", directory: source }),
            projectID: created.projectID,
          })

          const error = yield* session.move({ sessionID: created.id, directory: destination }).pipe(Effect.flip)

          expect(error).toEqual(new Session.DestinationUnavailableError({ directory: destination }))
          expect((yield* session.get(created.id)).zone.directory).toBe(source)
          expect(yield* session.inbox(created.id)).toEqual([])
        }),
      ),
    ),
  )

  it.effect("applies a move immediately when the source directory no longer exists", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
          yield* Effect.promise(() => fs.mkdir("/home/movetest/other", { recursive: true }))
          const session = yield* Session.Service
          const bus = yield* Bus.Service
          const destination = AbsolutePath.make("/home/movetest/other")
          const source = AbsolutePath.make("/home/movetest/source")
          yield* Effect.promise(() => mkdir(source))
          const created = yield* session.create({ zone: "movetest" })
          yield* bus.publish(SessionEvent.Moved, {
            sessionID: created.id,
            zone: Location.Ref.make({ zone: "movetest", directory: source }),
            projectID: created.projectID,
          })
          const pending = yield* session.synthetic({
            sessionID: created.id,
            text: "Keep queued",
            delivery: "queue",
            resume: false,
          })
          yield* bus.publish(SessionEvent.InboxEnqueued, {
            inboxID: SessionMessage.ID.create(),
            sessionID: created.id,
            item: {
              type: "move",
              payload: {
                zone: Location.Ref.make({ zone: "movetest", directory: AbsolutePath.make("/home/movetest") }),
                projectID: Project.ID.global,
              },
              delivery: "steer",
            },
          })
          yield* Effect.promise(() => rm(source, { recursive: true }))

          yield* session.move({ sessionID: created.id, directory: destination })

          expect((yield* session.get(created.id)).zone.directory).toBe(destination)
          expect(yield* session.inbox(created.id)).toEqual([pending])

          // A second idle move is applied directly instead of parking another move row.
          yield* session.move({ sessionID: created.id, directory: destination })
          expect(yield* session.inbox(created.id)).toEqual([pending])

          const steered = yield* session.create({
            zone: "movetest",
          })
          yield* session.move({ sessionID: steered.id, directory: destination, delivery: "queue" })
          expect((yield* session.get(steered.id)).zone.directory).toBe(destination)
          expect(yield* session.inbox(steered.id)).toEqual([])
        }),
      ),
    ),
  )

  // Windows needs elevated rights to create directory symlinks.
  ;(process.platform === "win32" ? it.effect.skip : it.effect)(
    "resolves a destination reached through a symlinked parent",
    () =>
      tmpdirScoped().pipe(
        Effect.flatMap((tmp) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
            const session = yield* Session.Service
            const source = AbsolutePath.make("/home/movetest/source")
            const destination = AbsolutePath.make("/home/movetest/real/dest")
            yield* Effect.promise(() => mkdir(source))
            yield* Effect.promise(() => mkdir(destination, { recursive: true }))
            yield* Effect.promise(() => symlink("/home/movetest/real", "/home/movetest/link"))
            const created = yield* session.create({ zone: "movetest" })
            yield* Effect.promise(() => rm(source, { recursive: true }))

            yield* session.move({
              sessionID: created.id,
              directory: AbsolutePath.make("/home/movetest/link/dest"),
            })

            expect((yield* session.get(created.id)).zone.directory).toBe(destination)
          }),
        ),
      ),
  )

  for (const removed of [false, true]) {
    it.effect(`moves children from the ${removed ? "removed" : "same"} source with their parent`, () =>
      tmpdirScoped().pipe(
        Effect.flatMap((tmp) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
            yield* ensureZoneHome()
            const session = yield* Session.Service
            const bus = yield* Bus.Service
            const source = AbsolutePath.make("/home/movetest/source")
            const other = AbsolutePath.make("/home/movetest/other")
            const destination = AbsolutePath.make("/home/movetest/dest")
            yield* Effect.promise(() => Promise.all([mkdir(source), mkdir(other), mkdir(destination)]))
            const parent = yield* session.create({ zone: "movetest" })
            yield* bus.publish(SessionEvent.Moved, {
              sessionID: parent.id,
              zone: Location.Ref.make({ zone: "movetest", directory: source }),
              projectID: parent.projectID,
            })
            const child = yield* session.create({ parentID: parent.id })
            const grandchild = yield* session.create({ parentID: child.id })
            const elsewhere = yield* session.create({ parentID: parent.id })
            for (const id of [child.id, grandchild.id]) {
              yield* bus.publish(SessionEvent.Moved, {
                sessionID: id,
                zone: Location.Ref.make({ zone: "movetest", directory: source }),
                projectID: parent.projectID,
              })
            }
            yield* bus.publish(SessionEvent.Moved, {
              sessionID: elsewhere.id,
              zone: Location.Ref.make({ zone: "movetest", directory: other }),
              projectID: Project.ID.global,
            })
            if (removed) yield* Effect.promise(() => rm(source, { recursive: true }))

            yield* session.move({ sessionID: parent.id, directory: destination })

            for (const id of [parent.id, child.id, grandchild.id]) {
              expect((yield* session.get(id)).zone.directory).toBe(destination)
              expect(yield* session.inbox(id)).toEqual([])
            }
            expect((yield* session.get(elsewhere.id)).zone.directory).toBe(other)
            expect(yield* session.inbox(elsewhere.id)).toEqual([])
          }),
        ),
      ),
    )
  }

  itWithActiveExecution.live("defers an active move when the source directory no longer exists", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => fs.rm("/home/movetest", { recursive: true, force: true }))
          yield* ensureZoneHome()
          const session = yield* Session.Service
          const execution = yield* SessionExecution.Service
          const source = AbsolutePath.make("/home/movetest/source")
          const destination = AbsolutePath.make("/home/movetest")
          yield* Effect.promise(() => mkdir(source))
          const created = yield* session.create({ zone: "movetest" })
          yield* (yield* Bus.Service).publish(SessionEvent.Moved, {
            sessionID: created.id,
            zone: Location.Ref.make({ zone: "movetest", directory: source }),
            projectID: created.projectID,
          })

          // Hold real execution open so the move cannot be consumed before admission is checked.
          yield* execution.wake(created.id)
          expect(yield* execution.isActive(created.id)).toBe(true)
          yield* Effect.promise(() => rm(source, { recursive: true }))

          yield* session.move({ sessionID: created.id, directory: destination })

          expect((yield* session.get(created.id)).zone.directory).toBe(source)
          expect(yield* session.inbox(created.id)).toMatchObject([
            {
              type: "move",
              delivery: "steer",
              payload: { zone: { zone: "movetest", directory: "/home/movetest" } },
            },
          ])
          expect(yield* execution.isActive(created.id)).toBe(true)

          yield* execution.interrupt(created.id)
          yield* execution.awaitIdle(created.id)
        }),
      ),
    ),
  )

  it.effect("keeps a moved session out of its former directory's new identity", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const session = yield* Session.Service
          const bus = yield* Bus.Service
          const previous = AbsolutePath.make("/home/movetest/previous")
          const created = yield* session.create({ zone: "movetest" })

          // Moves are admitted through the inbox and applied by the drain;
          // publish the applied move directly since execution is a no-op here.
          yield* bus.publish(SessionEvent.Moved, {
            sessionID: created.id,
            zone: Location.Ref.make({ zone: "movetest", directory: AbsolutePath.make("/home/movetest") }),
            projectID: Project.ID.global,
          })
          // The former directory becomes a project after the session left it.
          yield* bus.publish(Worktree.Event.Resolved, {
            projectID: Project.ID.make("adopting"),
            directory: previous,
            previous: Project.ID.global,
          })

          expect(yield* session.get(created.id)).toMatchObject({
            projectID: Project.ID.global,
            zone: Location.Ref.make({ zone: "movetest", directory: AbsolutePath.make("/home/movetest") }),
            subpath: undefined,
          })
        }),
      ),
    ),
  )
})

describe("Session.move home expansion", () => {
  const isolated = testEffect(Layer.empty)
  // `~\` is the native form on Windows; elsewhere both spellings are `~/`.
  for (const separator of new Set(["/", path.sep]))
    isolated.live(`expands a destination written as ~${separator}dest`, () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const home = "/home/hometest"
        const destination = path.join(home, "dest")
        yield* Effect.promise(() => fs.rm(home, { recursive: true, force: true }))
        yield* Effect.promise(() => mkdir(destination, { recursive: true }))
        const context = yield* Layer.build(
          AppNodeBuilder.build(LayerNode.group([SessionMove.node, SessionStore.node, Bus.node, Project.node]), [
            Global.node.replace(
              Global.layerWith({
                home,
                data: path.join(tmp.path, "data"),
                cache: path.join(tmp.path, "cache"),
                config: path.join(tmp.path, "config"),
                state: path.join(tmp.path, "state"),
                tmp: path.join(tmp.path, "tmp"),
                bin: path.join(tmp.path, "cache", "bin"),
                log: path.join(tmp.path, "data", "log"),
                repos: path.join(tmp.path, "data", "repos"),
              }),
            ),
            Project.node.replace(globalProjectNode),
            SessionExecution.node.replace(SessionExecution.noopLayer),
            offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
        )
        const moves = Context.get(context, SessionMove.Service)
        const store = Context.get(context, SessionStore.Service)
        const bus = Context.get(context, Bus.Service)
        yield* Context.get(context, Project.Service).resolve(AbsolutePath.make(destination))
        const sessionID = Session.ID.create()
        yield* bus.publish(SessionEvent.Created, {
          sessionID,
          slug: "move-home",
          version: "test",
          projectID: Project.ID.global,
          zone: Location.Ref.make({ zone: "hometest", directory: AbsolutePath.make("/home/hometest") }),
        })

        yield* moves.move({ sessionID, directory: AbsolutePath.make(`~${separator}dest`) })
        expect((yield* store.get(sessionID))?.zone.directory).toBe(AbsolutePath.make(destination))
      }),
    )
})
