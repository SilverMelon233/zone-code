import { createMemo } from "solid-js"
import { BuiltinCommand } from "@zonecode/plugin/gui/builtin"
import { useCommand, type CommandSource } from "@/shell/commands/command"
import { usePluginHost, type Item } from "./host"

/** Publishes plugin commands as `${plugin}.${id}` in the host command registry. */
export function PluginCommands() {
  const host = usePluginHost()
  const command = useCommand()
  // Plugins activate in whatever order their entries load; list them in definition order, then registration order.
  const rank = createMemo(() => new Map(host.definitions().map((definition, index) => [definition.id, index])))
  const order = (plugin: string) => rank().get(plugin) ?? rank().size
  command.register("plugins", () =>
    pluginCommandItems(host.items(BuiltinCommand))
      .toSorted((a, b) => order(a.plugin) - order(b.plugin))
      .map((item) => ({
        id: `${item.plugin}.${item.value.id}`,
        plugin: item.plugin,
        title: item.value.title,
        description: item.value.description,
        keywords: item.value.keywords,
        category: item.value.group,
        slash: item.value.slash?.name,
        slashArguments: item.value.slash?.arguments,
        slashAfter: item.value.slash?.after,
        suggested: item.value.suggested,
        featured: item.value.featured,
        disabled: item.value.enabled === false,
        hidden: item.value.hidden,
        onSelect: (_source?: CommandSource, input?: string) => item.value.run(input),
      })),
  )

  return null
}

/**
 * One item per published command id. A plugin may contribute the same command from several mounted owners, such as one
 * per cached timeline; the newest wins, as the newest keyed registration does in the command registry.
 */
export function pluginCommandItems(items: readonly Item<BuiltinCommand>[]) {
  return [...new Map(items.map((item) => [`${item.plugin}.${item.value.id}`, item])).values()]
}
