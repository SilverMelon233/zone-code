import { describe, expect, test } from "bun:test"
import type { PromptProject } from "@/new-session/project/selector"
import {
  createLocationDialogState,
  projectEntryID,
  transitionLocationDialog,
  type LocationDialogEvent,
  type LocationDialogState,
  type LocationDialogTransition,
  type LocationEntry,
} from "./machine"

const apollo = { key: "http://apollo.test:4096", name: "apollo", kind: "remote" } as const

const project: PromptProject = { id: "proj_zonecode", worktree: "/home/dax/zonecode", vcs: "git", server: apollo }

const sst: PromptProject = { id: "proj_sst", worktree: "/home/dax/sst", vcs: "git", server: apollo }

const add: LocationEntry = { id: "add", type: "add" }

const other: LocationEntry = { id: "other", type: "other" }

const query = (value: string): LocationDialogEvent => ({ type: "query.changed", query: value })

const openProject = (active: string | undefined): Extract<LocationDialogEvent, { type: "chosen" }> => ({
  type: "chosen",
  entry: add,
  active,
  choosesServer: true,
})

const key = (
  name: string,
  input: Partial<Extract<LocationDialogEvent, { type: "key.down" }>> = {},
): LocationDialogEvent => ({
  type: "key.down",
  key: name,
  direction: "ltr",
  atStart: true,
  atEnd: true,
  active: undefined,
  choosesServer: true,
  ...input,
})

function run(events: LocationDialogEvent[], state: LocationDialogState = createLocationDialogState()) {
  const initial: LocationDialogTransition = { state, effects: [], handled: false, stop: false }

  return events.reduce((acc, event) => transitionLocationDialog(acc.state, event), initial)
}

const back: LocationDialogEvent = { type: "back" }

describe("location dialog steps", () => {
  test("Open project on the server step keeps its search and history", () => {
    const servers = run([openProject("add"), query("apo")])
    const next = transitionLocationDialog(servers.state, openProject(undefined))
    expect(next.state).toBe(servers.state)
    expect(next.effects).toEqual([])
  })

  test("Open project from Other projects returns to it with its own active row", () => {
    const servers = run([
      { type: "chosen", entry: other, active: "other", choosesServer: true },
      query("sst"),
      openProject(projectEntryID(sst)),
    ])

    expect(servers.state.type).toBe("servers")

    const others = transitionLocationDialog(servers.state, back)
    expect(others.state).toMatchObject({ type: "others", query: "sst" })
    expect(others.effects).toEqual([{ type: "focus", active: projectEntryID(sst) }])

    const projects = transitionLocationDialog(others.state, back)
    expect(projects.state).toEqual({ type: "projects", query: "", history: [] })
    expect(projects.effects).toEqual([{ type: "focus", active: "other" }])
  })

  test("the projects step leaves Escape and plain keys to the dialog and the list", () => {
    const state = createLocationDialogState()

    for (const name of ["Escape", "Backspace", "ArrowDown", "Enter"])
      expect(transitionLocationDialog(state, key(name))).toEqual({ state, effects: [], handled: false, stop: false })
  })

  test("choosing a project selects it", () => {
    const state = createLocationDialogState()
    expect(
      transitionLocationDialog(state, {
        type: "chosen",
        entry: { id: projectEntryID(project), type: "project", project },
        active: projectEntryID(project),
        choosesServer: true,
      }),
    ).toMatchObject({ state, effects: [{ type: "project.select", project }] })

    expect(
      transitionLocationDialog(createLocationDialogState(), { ...openProject("add"), choosesServer: false }),
    ).toMatchObject({ effects: [{ type: "project.add" }] })
  })

  test("an unchanged query and a back with nowhere to go keep the state", () => {
    const state = createLocationDialogState()
    expect(transitionLocationDialog(state, query("")).state).toBe(state)
    expect(transitionLocationDialog(state, back).state).toBe(state)
  })
})
