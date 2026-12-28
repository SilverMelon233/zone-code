import { Icon } from "@zonecode/ui/icon"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"

/** A row in the vertical sidebar's action block: All sessions, Settings and the like. */
export function SidebarAction(props: {
  action: string
  icon: string
  label: string
  pressed?: boolean
  current?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-titlebar-tab-action
      data-action={props.action}
      data-state={props.pressed || props.current ? "pressed" : undefined}
      class="group flex h-7 w-full shrink-0 items-center gap-2 rounded-[6px] px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-faint hover:text-v2-text-text-base data-[state=pressed]:text-v2-text-text-base"
      aria-label={props.label}
      aria-pressed={props.pressed}
      aria-current={props.current ? "page" : undefined}
      onClick={props.onClick}
    >
      <Icon name={props.icon} class="shrink-0" />
      <span class="min-w-0 truncate">{props.label}</span>
    </button>
  )
}

/** What the sidebar's home action is called in the current layout. */
export function useSidebarHomeLabel() {
  const settings = useSettings()

  const language = useLanguage()

  return () => {
    if (settings.appearance.navigationPrototype()) return language.t("sidebar.sessions")

    if (settings.appearance.homeSearch()) return language.t("navigation.allSessions")

    return language.t("home.title")
  }
}
