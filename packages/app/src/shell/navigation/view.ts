import {
  DATE_SECTIONS,
  effectiveGroupBy,
  navigationKey,
  type DateSection,
  type DraftRow,
  type FamilyRequest,
  type ListView,
  type NavDraft,
  type NavigationKey,
  type NavigationSettings,
  type NavSession,
  type Row,
  type Section,
  type SectionHeading,
  type SectionKind,
  type SessionRow,
  type Status,
  type ViewInput,
} from "./model"

/**
 * Where every session appears: drafts first, then Pinned, your groups, the grouped list, the Running shelf and
 * Archived, each newest activity first. Show limits the ungrouped list, or each headed group when grouped; rows that
 * need you, the selected row and running rows always show.
 */
export function navigationView(input: ViewInput, settings: NavigationSettings): ListView {
  const sessions = new Map(input.sessions.map((session) => [session.key, session]))

  const request = familyRequests(input.sessions)

  const needsYou = (session: NavSession) => request.has(session.key)

  const hidden = (session: NavSession) => input.hiddenUntilReply?.[session.key] !== undefined

  const active = (session: NavSession) => needsYou(session) || (!session.archived && !hidden(session))

  const status = (session: NavSession): Status => request.get(session.key)?.kind ?? session.status

  const shown = input.sessions.filter(
    (session) => session.key === input.selected || active(session) || settings.archived,
  )

  const pins = new Set(input.pins)

  const zoneOf = (session: NavSession): Zone => {
    if (pins.has(session.key) && (active(session) || session.key === input.selected)) return "pinned"

    if (!active(session) && settings.archived) return "archived"

    return "active"
  }

  const zones = new Map(shown.map((session) => [session.key, zoneOf(session)]))

  const compare = recent

  const open = new Set(input.open)

  const row = (session: NavSession): SessionRow => ({
    kind: "session",
    key: session.key,
    session,
    status: status(session),
    request: request.get(session.key),
    pinned: pins.has(session.key),
    open: open.has(session.key),
    selected: input.selected === session.key,
    group: input.groups.groups.find((group) => group.id === input.groups.membership[session.key]),
    surfaced: needsYou(session) && (session.archived || hidden(session)),
    archived: zones.get(session.key) === "archived",
  })

  const entries = (list: NavSession[], order = compare) =>
    list.toSorted(order).map((session) => ({ row: row(session), parent: undefined as NavigationKey | undefined }))

  const placed = shown.filter((session) => zones.get(session.key) === "active")

  const shelf = new Set(
    settings.runningAtBottom ? placed.filter((session) => status(session) === "working").map((item) => item.key) : [],
  )

  const pinned = input.pins.flatMap((key) => {
    const session = sessions.get(key)

    return session !== undefined && zones.get(key) === "pinned" ? [session] : []
  })

  const archived = shown.filter((session) => zones.get(session.key) === "archived").toSorted(recent)

  const drafts = input.drafts
    .toSorted((a, b) => b.updated - a.updated)
    .map(
      (draft): Entry => ({
        row: draftRow(draft, open.has(draft.key), input.selected === draft.key),
        parent: undefined,
      }),
    )

  const unshelved = placed.filter((session) => !shelf.has(session.key))

  const groupIDs = new Set(input.groups.groups.map((group) => group.id))

  const groupOf = (session: NavSession) => {
    const id = input.groups.membership[session.key]

    return id !== undefined && groupIDs.has(id) ? id : undefined
  }

  const grouped = [
    ...input.groups.groups.map((group) =>
      spec(
        `group:${group.id}`,
        "group",
        { type: "group", group },
        entries(unshelved.filter((session) => groupOf(session) === group.id)),
      ),
    ),
    ...groupedSpecs(
      unshelved.filter((session) => groupOf(session) === undefined),
      input,
      settings,
      request,
      entries,
    ),
  ]

  const specs: Spec[] = [
    spec("drafts", "drafts", undefined, drafts),
    spec(
      "pinned",
      "pinned",
      { type: "pinned" },
      pinned.flatMap((session) => entries([session])),
    ),
    ...grouped,
    spec(
      "working",
      "working",
      { type: "running" },
      entries(
        placed.filter((session) => shelf.has(session.key)),
        started,
      ),
    ),
    spec(
      "archived",
      "archived",
      { type: "archived" },
      archived.flatMap((session) => entries([session])),
    ),
  ]

  const dates = dateWindow(grouped, input, settings)

  // A date section outside Show's window lists only what must show, and drops out when that's nothing.
  const finished = specs.flatMap((item) => {
    if (item.entries.length === 0 && item.heading?.type !== "group") return []

    const section = finish(item, input, settings, dates.get(item.id))

    return dates.get(item.id)?.open === false && section.rows.length === 0 ? [] : [section]
  })

  // A project or server with nothing in Show's window drops out, and projects get no Show more, unless none of them
  // would keep a row; then they all stay, with Show more, so older sessions stay reachable. Pinned, the Running tray
  // and Archived don't count: a pinned session alone mustn't hide every project.
  const headed = (section: Section) => section.heading?.type === "zone" || section.heading?.type === "server"

  const kept = finished.flatMap((section) => {
    const type = section.heading?.type

    if (!headed(section)) return [section]

    if (!section.collapsed && section.rows.length === 0) return []

    return [type === "zone" ? { ...section, more: 0 } : section]
  })

  const sections = kept.some((section) => headed(section) && section.rows.length > 0) ? kept : finished

  const base = input.sessions.filter((session) => active(session) || settings.archived)

  return {
    sections,
    order: sections.flatMap((section) => section.rows.map((item) => item.key)),
    empty: base.length === 0 && input.drafts.length === 0,
  }
}

/** The request each session's row shows: its own. */
export function familyRequests(sessions: NavSession[]) {
  const own = (session: NavSession): FamilyRequest[] =>
    (session.status === "approval" || session.status === "question") && session.requestSince !== undefined
      ? [{ key: session.key, kind: session.status, since: session.requestSince }]
      : []

  return new Map(
    sessions.flatMap((session) => {
      const oldest = own(session).toSorted((a, b) => a.since - b.since)[0]

      return oldest ? [[session.key, oldest] as const] : []
    }),
  )
}

type Zone = "pinned" | "archived" | "active"

type Entry = { row: Row; parent: NavigationKey | undefined }

type Spec = { id: string; kind: SectionKind; heading: SectionHeading | undefined; entries: Entry[] }

type Bucket = { id: string; heading: SectionHeading; rank: number; name: string }

type Order = (a: NavSession, b: NavSession) => number

const spec = (id: string, kind: SectionKind, heading: SectionHeading | undefined, entries: Entry[]): Spec => ({
  id,
  kind,
  heading,
  entries,
})

const draftRow = (draft: NavDraft, open: boolean, selected: boolean): DraftRow => ({
  kind: "draft",
  key: draft.key,
  draft,
  open,
  selected,
})

const DAY = 24 * 60 * 60 * 1000

/** The windows Show more widens through, in days. */
const SHOW_STEPS = [1, 7, 30, Infinity]

export function showWindowDays(settings: Pick<NavigationSettings, "show" | "showDays">) {
  if (settings.show === "day") return 1

  if (settings.show === "week") return 7

  if (settings.show === "month") return 30

  if (settings.show === "custom") return settings.showDays

  return Infinity
}

const byKey: Order = (a, b) => {
  if (a.key === b.key) return 0

  return a.key < b.key ? -1 : 1
}

const recent: Order = (a, b) => b.activity - a.activity || byKey(a, b)

const started: Order = (a, b) =>
  (a.runSince ?? Number.MAX_SAFE_INTEGER) - (b.runSince ?? Number.MAX_SAFE_INTEGER) || byKey(a, b)

const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })

function groupedSpecs(
  sessions: NavSession[],
  input: ViewInput,
  settings: NavigationSettings,
  request: Map<NavigationKey, FamilyRequest>,
  entries: (sessions: NavSession[], order?: Order) => Entry[],
): Spec[] {
  const groupBy = effectiveGroupBy(settings.groupBy, input.servers.length)

  if (groupBy === "none") return [spec("main", "main", undefined, entries(sessions))]

  if (groupBy === "status") {
    const sectionOf = (session: NavSession) => {
      if (request.has(session.key)) return "attention"

      if (session.status === "working") return "running"

      return "recent"
    }

    const waiting: Order = (a, b) => (request.get(a.key)?.since ?? 0) - (request.get(b.key)?.since ?? 0) || byKey(a, b)

    const orders = { attention: waiting, running: started, recent: undefined }

    return (["attention", "running", "recent"] as const).map((status) =>
      spec(
        `status:${status}`,
        "group",
        { type: "status", status },
        entries(
          sessions.filter((session) => sectionOf(session) === status),
          orders[status],
        ),
      ),
    )
  }

  if (groupBy === "date") {
    const sectionOf = dateSectioner(input.now, input.weekStart ?? 1)

    return DATE_SECTIONS.map((date) =>
      spec(
        `date:${date}`,
        "group",
        { type: "date", date },
        entries(sessions.filter((session) => sectionOf(session.activity) === date)),
      ),
    )
  }

  const bucketOf = bucketer(input, groupBy)

  const tagged = sessions.map((session) => ({ session, bucket: bucketOf(session) }))

  const buckets = [...new Map(tagged.map((item) => [item.bucket.id, item.bucket])).values()].toSorted(
    (a, b) => a.rank - b.rank || compareNames(a.name, b.name),
  )

  return buckets.map((bucket) =>
    spec(
      bucket.id,
      "group",
      bucket.heading,
      entries(tagged.flatMap((item) => (item.bucket.id === bucket.id ? [item.session] : []))),
    ),
  )
}

function bucketer(input: ViewInput, groupBy: "zone" | "server"): (session: NavSession) => Bucket {
  if (groupBy === "server")
    return (session) => {
      const index = input.servers.findIndex((server) => server.key === session.server)

      const name = input.servers[index]?.name ?? session.server

      return {
        id: `server:${session.server}`,
        heading: { type: "server", server: session.server, name },
        rank: index === -1 ? input.servers.length : index,
        name,
      }
    }

  return (session) => {
    if (session.zoneID === undefined)
      return {
        id: "zone:none",
        heading: { type: "zone", server: session.server, zoneID: undefined, name: "" },
        rank: 1,
        name: "",
      }

    const name =
      input.projects.find((project) => project.server === session.server && project.id === session.zoneID)?.name ??
      session.zoneID

    return {
      id: `zone:${navigationKey(session.server, session.zoneID)}`,
      heading: { type: "zone", server: session.server, zoneID: session.zoneID, name },
      rank: 0,
      name,
    }
  }
}

function finish(item: Spec, input: ViewInput, settings: NavigationSettings, date?: DateWindow): Section {
  // Today can't collapse: at midnight its sessions would slide into a collapsed Yesterday.
  const collapsible = item.heading !== undefined && !(item.heading.type === "date" && item.heading.date === "today")

  const collapsed = collapsible && input.view.collapsed[item.id] === true

  const rows = collapsed
    ? item.entries.filter((entry) => entry.row.selected).map((entry) => entry.row)
    : date?.open
      ? item.entries.map((entry) => entry.row)
      : limited(item, input, settings, date ? Infinity : undefined)

  const rendered = new Set<string>(rows.map((row) => row.key))

  const hidden = item.entries.map((entry) => entry.row).filter((row) => !rendered.has(row.key))

  return {
    id: item.id,
    kind: item.kind,
    heading: item.heading,
    collapsible,
    collapsed,
    rows,
    more: collapsed ? 0 : (date?.more ?? hidden.length),
    hiddenMark: collapsed ? hiddenMark(hidden) : undefined,
    unread: sessionKeys(item, (status) => status === "unread" || status === "failed"),
    read: sessionKeys(item, (status) => status === "idle"),
    running: sessionKeys(item, (status) => status === "working").length,
  }
}

/** The rows inside the window, plus every row that is selected, needs you or is running, each with its parents. */
function limited(item: Spec, input: ViewInput, settings: NavigationSettings, from?: number) {
  const since = from ?? sectionSince(item, input, settings)

  if (since === undefined) return item.entries.map((entry) => entry.row)

  const fresh = (row: Row) => row.kind === "draft" || row.session.activity >= since

  const keep = new Set(
    item.entries.flatMap((entry) => (fresh(entry.row) || forced(entry.row) ? [entry.row.key] : [])),
  )

  return item.entries.filter((entry) => keep.has(entry.row.key)).map((entry) => entry.row)
}

/**
 * Where the section's window starts, or undefined when it shows everything. Each Show more widens it to the next of
 * `SHOW_STEPS` that adds a row, so a click never reveals nothing.
 */
function sectionSince(item: Spec, input: ViewInput, settings: NavigationSettings) {
  if (item.kind !== "group" && item.kind !== "main") return undefined

  const base = showWindowDays(settings)

  const inside = (days: number) =>
    item.entries.filter(
      (entry) =>
        entry.row.kind === "draft" || forced(entry.row) || entry.row.session.activity >= input.now - days * DAY,
    ).length

  const reveals: number[] = []

  SHOW_STEPS.forEach((days) => {
    if (days > base && inside(days) > inside(reveals.at(-1) ?? base)) reveals.push(days)
  })

  const days = [base, ...reveals][Math.min(input.view.expanded[item.id] ?? 0, reveals.length)]

  return days === Infinity ? undefined : input.now - days * DAY
}

type DateWindow = { open: boolean; more: number }

/**
 * Group by Date shows whole sections: every one with a session inside Show's window lists all of it, or the newest
 * one when none has. Each Show more, under the last open section, opens the next. The others list only what must show.
 */
function dateWindow(specs: Spec[], input: ViewInput, settings: NavigationSettings) {
  const dates = specs.filter((item) => item.heading?.type === "date")

  const days = showWindowDays(settings)

  const since = days === Infinity ? -Infinity : input.now - days * DAY

  const optional = (item: Spec) => item.entries.filter((entry) => !forced(entry.row))

  const held = dates.filter((item) => optional(item).length > 0)

  const reached = held.filter((item) =>
    optional(item).some((entry) => entry.row.kind === "session" && entry.row.session.activity >= since),
  ).length

  const extra = dates.reduce((sum, item) => sum + (input.view.expanded[item.id] ?? 0), 0)

  const count = Math.min(held.length, Math.max(reached, Math.min(1, held.length)) + extra)

  const open = new Set(held.slice(0, count).map((item) => item.id))

  const later = held.slice(count).reduce((sum, item) => sum + optional(item).length, 0)

  return new Map<string, DateWindow>(
    dates.map((item) => [item.id, { open: open.has(item.id), more: item.id === held[count - 1]?.id ? later : 0 }]),
  )
}

/** Which date section an activity time falls in, from local midnight and the week start (0 Sunday … 6 Saturday). */
export function dateSectioner(now: number, weekStart: number) {
  const day = (offset: number, from = now) => {
    const date = new Date(from)

    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() + offset)

    return date.getTime()
  }

  const today = day(0)

  const yesterday = day(-1)

  const week = day(-((new Date(today).getDay() - weekStart + 7) % 7))

  const lastWeek = day(-7, week)

  const month = new Date(today).setDate(1)

  return (activity: number): DateSection => {
    if (activity >= today) return "today"

    if (activity >= yesterday) return "yesterday"

    if (activity >= week) return "week"

    if (activity >= lastWeek) return "lastWeek"

    if (activity >= month) return "month"

    return "older"
  }
}

/**
 * Week info, which TypeScript's lib doesn't declare yet: `getWeekInfo()` in current Chromium and Safari, a `weekInfo`
 * getter in older ones, and neither in Firefox.
 */
type WeekLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }

/** The locale's first day of the week, 0 for Sunday … 6 for Saturday; Monday where the browser can't tell. */
export function localeWeekStart(locale: string) {
  const value = weekLocale(locale)

  return ((value?.getWeekInfo?.() ?? value?.weekInfo)?.firstDay ?? 1) % 7
}

// Some Linux webviews report `navigator.language` as "", "C" or "C.UTF-8", which `Intl.Locale` rejects with a RangeError.
function weekLocale(locale: string): WeekLocale | undefined {
  try {
    return new Intl.Locale(locale)
  } catch {
    return undefined
  }
}

function sessionKeys(item: Spec, matches: (status: Status) => boolean) {
  return item.entries.flatMap((entry) =>
    entry.row.kind === "session" && matches(entry.row.status) ? [entry.row.key] : [],
  )
}

function forced(row: Row) {
  return row.selected || (row.kind === "session" && (row.request !== undefined || row.status === "working"))
}

function hiddenMark(rows: Row[]): Section["hiddenMark"] {
  const sessions = rows.flatMap((row) => (row.kind === "session" ? [row] : []))

  if (sessions.some((row) => row.request !== undefined)) return "attention"

  if (sessions.some((row) => row.status === "unread" || row.status === "failed")) return "unread"

  if (sessions.some((row) => row.status === "working")) return "working"

  return undefined
}
