import { Show } from "solid-js"
import { usePlugin, type MountedSession } from "@zonecode/plugin/gui"

type ServiceProps = {
  session: MountedSession
  directory: string
  shown: boolean
  /** Closes the details popover, once an action opened something beside it. */
  onClose?: () => void
}

export function SessionServerPanel(props: ServiceProps & { mobile?: boolean }) {
  const ctx = usePlugin()
  const name = () => (ctx.servers.list().length < 2 ? ctx.t("server") : props.session.server.name)

  return (
    <Show
      when={props.directory}
      keyed
      fallback={
        <section class="session-summary-card" data-section="server">
          <ServerHeading name={name()} />
        </section>
      }
    >
      <section class="session-summary-card" data-section="server">
        <ServerHeading name={name()} />
      </section>
    </Show>
  )
}

function ServerHeading(props: { name: string }) {
  return (
    <h2 class="session-summary-row session-summary-heading">
      <span dir="auto" class="session-summary-label">
        {props.name}
      </span>
    </h2>
  )
}
