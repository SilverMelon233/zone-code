import { createSimpleContext } from "@zonecode/ui/context"
import { type Accessor, batch, createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Predicate, Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import { useLanguage } from "@/runtime/i18n/language"
import { Persist, persisted } from "@/runtime/persistence/storage"

const SUGGESTED_PREFIX = "suggested."

const PALETTE_ID = "command.palette"

export const COMMAND_SEARCH_ID = "commands.search"

export const CommandSection = Schema.Literals(["general", "session", "navigation", "model", "terminal", "prompt"])

export type CommandSection = typeof CommandSection.Type

export interface CommandOption {
  id: string
  /** The GUI plugin that contributes the command. */
  plugin?: string
  title: string
  description?: string
  /** Extra words the command palette matches, separated by spaces. */
  keywords?: string
  category?: string
  section?: CommandSection
  slash?: string
  slashArguments?: boolean
  /** Listed right after the option whose slash name this is, when one is registered. */
  slashAfter?: string
  suggested?: boolean
  /** Listed when the command palette opens without a query. Host commands are listed by id instead. */
  featured?: boolean
  disabled?: boolean
  hidden?: boolean
  onSelect?: (source?: CommandSource, input?: string) => void | false | Promise<void>
  onHighlight?: () => (() => void) | void
}

export function commandPaletteOptions(options: CommandOption[]) {
  return options.filter(
    (option) =>
      !option.disabled && !option.hidden && !option.id.startsWith(SUGGESTED_PREFIX) && option.id !== "file.open",
  )
}

export type CommandSource = "palette" | "slash"

const CommandCatalogItem = Persistence.struct({
  plugin: Schema.optional(Schema.String),
  title: Schema.String,
  description: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  section: Persistence.optional(CommandSection),
  slash: Schema.optional(Schema.String),
  hidden: Schema.optional(Schema.Boolean),
})

export const CommandCatalog = Schema.Record(Schema.String, Schema.mutableKey(CommandCatalogItem))

export type CommandCatalog = typeof CommandCatalog.Type

export type CommandRegistration = {
  key?: string
  options: Accessor<CommandOption[]>
}

export function addCommandRegistration(registrations: CommandRegistration[], entry: CommandRegistration) {
  return [entry, ...registrations]
}

export function activeCommandRegistrations(registrations: CommandRegistration[]) {
  const keys = new Set<string>()

  return registrations.filter((entry) => {
    if (entry.key === undefined) return true

    if (keys.has(entry.key)) return false
    keys.add(entry.key)

    return true
  })
}

// Each option with `slashAfter` follows the first option with that slash name, so a command from another
// registration can sit inside that registration's slash list.
function placeAfterSlash(options: CommandOption[]) {
  const anchors = new Map<string, CommandOption>()
  options.forEach((option) => {
    if (option.slash && !option.slashAfter && !anchors.has(option.slash)) anchors.set(option.slash, option)
  })
  const moved = options.filter((option) => option.slashAfter && anchors.has(option.slashAfter))

  if (moved.length === 0) return options

  return options.flatMap((option) => {
    if (moved.includes(option)) return []

    if (!option.slash || anchors.get(option.slash) !== option) return [option]

    return [option, ...moved.filter((item) => item.slashAfter === option.slash)]
  })
}

export const { use: useCommand, provider: CommandProvider } = createSimpleContext({
  name: "Command",
  init: () => {
    const language = useLanguage()

    const [store, setStore] = createStore<{ registrations: CommandRegistration[] }>({
      registrations: [],
    })

    const warnedDuplicates = new Set<string>()

    const [catalog, setCatalog, _, catalogReady] = persisted(Persist.global("command.catalog.v1"), CommandCatalog, {})

    const registered = createMemo(() => {
      const seen = new Set<string>()
      const all: CommandOption[] = []

      for (const reg of activeCommandRegistrations(store.registrations)) {
        for (const opt of reg.options()) {
          if (seen.has(opt.id)) {
            if (import.meta.env.DEV && !warnedDuplicates.has(opt.id)) {
              warnedDuplicates.add(opt.id)
              console.warn(`[command] duplicate command id "${opt.id}" registered; keeping first entry`)
            }

            continue
          }

          seen.add(opt.id)
          all.push(opt)
        }
      }

      return placeAfterSlash(all)
    })

    createEffect(() => {
      if (!catalogReady()) return

      batch(() =>
        registered().forEach((opt) => {
          if (!opt.title) return
          setCatalog(
            opt.id,
            reconcile({
              plugin: opt.plugin,
              title: opt.title,
              description: opt.description,
              category: opt.category,
              section: opt.section,
              slash: opt.slash,
            }),
          )
        }),
      )
    })

    const catalogOptions = createMemo(() => Object.entries(catalog).map(([id, meta]) => ({ id, ...meta })))

    const options = createMemo(() => {
      const resolved = registered()
      const suggested = resolved.filter((x) => x.suggested && !x.disabled)

      return [
        ...suggested.map((x) => ({
          ...x,
          id: SUGGESTED_PREFIX + x.id,
          category: language.t("command.category.suggested"),
        })),
        ...resolved,
      ]
    })

    const optionMap = createMemo(() => {
      const map = new Map<string, CommandOption>()

      for (const option of options()) {
        map.set(option.id, option)
        const action = option.id.startsWith(SUGGESTED_PREFIX) ? option.id.slice(SUGGESTED_PREFIX.length) : option.id
        if (!map.has(action)) map.set(action, option)
      }

      return map
    })

    const run = (id: string, source?: CommandSource, input?: string) => {
      const option = optionMap().get(id)

      return option?.onSelect?.(source, input)
    }

    const showPalette = () => {
      run(PALETTE_ID, "palette")
    }

    function register(cb: () => CommandOption[]): void
    function register(key: string, cb: () => CommandOption[]): void
    function register(key: string | (() => CommandOption[]), cb?: () => CommandOption[]) {
      const id = Predicate.isString(key) ? key : undefined
      const next = Predicate.isString(key) ? cb : key

      if (!next) return
      const options = createMemo(next)

      const entry: CommandRegistration = {
        key: id,
        options,
      }

      // Register only committed owners. Updating the registry during a transition
      // can restore its pending snapshot after the outgoing owner's cleanup.
      onMount(() => setStore("registrations", (arr) => addCommandRegistration(arr, entry)))
      onCleanup(() => {
        setStore("registrations", (arr) => arr.filter((x) => x !== entry))
      })
    }

    return {
      register,
      trigger(id: string, source?: CommandSource, input?: string) {
        return run(id, source, input)
      },
      title(id: string) {
        return optionMap().get(id)?.title
      },
      show: showPalette,
      get catalog() {
        return catalogOptions()
      },
      get options() {
        return options()
      },
    }
  },
})
