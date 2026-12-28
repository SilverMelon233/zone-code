import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, type JSX } from "solid-js"
import { useCommand, type CommandOption } from "@/shell/commands/command"
import { useDialog } from "@zonecode/ui/context/dialog"
import { previewSelectedLines } from "@zonecode/session-ui/pierre/selection-bridge"
import { useFile, selectionFromLines, type FileSelection } from "@/workspaces/files/model"
import { useLanguage } from "@/runtime/i18n/language"
import { useComposerState } from "@/composer/persistence"
import { useServerSDK } from "@/runtime/server/client"
import { useData, useServer } from "@/runtime/server/current"
import { formatServerError } from "@/runtime/server/errors"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { showToast } from "@/shell/notifications/toast"
import { useSessionExporter } from "@/session/commands/export-session"
import { usePlatform } from "@/runtime/platform/platform"
import type { SessionModel } from "@/session/model"
import type { SessionRevert } from "@/session/revert"
import type { Region } from "@/runtime/plugin/panels"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { useQueryClient } from "@tanstack/solid-query"
import {
  createSessionCommandsState,
  transitionSessionCommands,
  type SessionCommandsEffect,
  type SessionCommandsEvent,
  type SessionDialogKind,
} from "@/session/commands/machine"

type SessionCommandSource = {
  identity: SessionModel["identity"]
  data: Pick<SessionModel["data"], "info">
  history: Pick<SessionModel["history"], "visibleUserMessages">
  layout: SessionModel["layout"]
}

export type SessionCommandContext = {
  session: SessionCommandSource
  forkMessageID?: string
  region: Region
  background: {
    blocking: () => boolean
    move: () => Promise<void>
  }
  navigateMessageByOffset: (offset: number) => void
  jumpToMessage: (id: string) => void
  revert: Pick<SessionRevert, "undo" | "redo" | "canUndo" | "canRedo">
  focusInput: () => void
  // The composer's model, which a compaction runs with.
  model: () => { id: string; providerID: string; variant?: string } | undefined
}

const withCategory = (category: string) => {
  return (option: Omit<CommandOption, "category">): CommandOption => ({
    ...option,
    category,
  })
}

// Loads a dialog's chunk and returns its renderer.
async function loadDialog(kind: SessionDialogKind, context: SessionCommandContext): Promise<() => JSX.Element> {
  if (kind === "jump") {
    const { DialogJumpToMessage } = await import("./dialog-jump-to-message")

    return () => <DialogJumpToMessage session={context.session} onJump={context.jumpToMessage} />
  }

  if (kind === "fork") {
    const { DialogFork } = await import("@/session/commands/fork-dialog")

    return () => <DialogFork />
  }

  if (kind === "forkMessage") {
    const { DialogForkMessage } = await import("@/session/commands/fork-dialog")
    const sessionID = context.session.identity.params.id
    const messageID = context.forkMessageID

    return () => <DialogForkMessage sessionID={sessionID ?? ""} messageID={messageID ?? ""} />
  }

  if (kind === "palette") {
    const { DialogCommandPalette } = await import("@/shell/commands/dialog")

    return () => <DialogCommandPalette />
  }

  return () => <></>
}

export const useSessionCommands = (actions: SessionCommandContext) => {
  const command = useCommand()
  const dialog = useDialog()
  const file = useFile()
  const language = useLanguage()
  const prompt = useComposerState()
  const serverSDK = useServerSDK()
  const server = useServer()
  const data = useData()
  const platform = usePlatform()
  const settings = useSettings()
  const exporter = useSessionExporter()
  const queryClient = useQueryClient()

  // The file the selected side tab shows; other tabs have no line selection.
  const activeFile = () => actions.region.selected()?.tab.file

  // Pinned tabs stay open, and hidden side-panel tabs do not claim Close Tab while the region is collapsed.
  const closableTab = () => {
    if (!actions.session.layout.view().side.opened()) return

    const entry = actions.region.selected()

    return entry && !entry.tab.pinned ? entry.key : undefined
  }

  const selectionPreview = (path: string, selection: FileSelection) => {
    const content = file.get(path)?.content?.content

    if (!content) return undefined

    return previewSelectedLines(content, { start: selection.startLine, end: selection.endLine })
  }

  const addSelectionToContext = (path: string, selection: FileSelection) => {
    const preview = selectionPreview(path, selection)
    prompt.context.add({ type: "file", path, selection, preview })
  }

  const canAddSelectionContext = () => {
    const path = activeFile()

    if (!path) return false

    return file.selectedLines(path) != null
  }

  const navigateMessageByOffset = actions.navigateMessageByOffset
  const focusInput = actions.focusInput

  const sessionCommand = withCategory(language.t("command.category.session"))
  const projectCommand = withCategory(language.t("command.category.project"))
  const fileCommand = withCategory(language.t("command.category.file"))
  const contextCommand = withCategory(language.t("command.category.context"))
  const viewCommand = withCategory(language.t("command.category.view"))
  const permissionsCommand = withCategory(language.t("command.category.permissions"))

  const [commandsState, setCommandsState] = createSignal(createSessionCommandsState())
  const jumpDialog = createUniqueId()
  onCleanup(() => dialog.close(jumpDialog))
  // Renders each dialog once its chunk has loaded.
  const dialogs: Partial<Record<SessionDialogKind, () => JSX.Element>> = {}
  let dialogTimer: ReturnType<typeof setTimeout> | undefined

  const dispatchCommands = (event: SessionCommandsEvent) => {
    const next = transitionSessionCommands(commandsState(), event)

    if (next.state !== commandsState()) setCommandsState(next.state)
    next.effects.forEach((effect) =>
      Promise.try(() => runCommandEffect(effect)).catch((cause: unknown) => console.error("[session.commands]", cause)),
    )
  }

  const runCommandEffect = (effect: SessionCommandsEffect) => {
    if (effect.type === "compact.run") {
      data.session.compact({ sessionID: effect.sessionID, model: actions.model() }).then(
        () => dispatchCommands({ type: "compact.succeeded", attempt: effect.attempt, sessionID: effect.sessionID }),
        (cause: unknown) =>
          dispatchCommands({ type: "compact.failed", attempt: effect.attempt, sessionID: effect.sessionID, cause }),
      )

      return
    }

    if (effect.type === "dialog.load") {
      const attempt = effect.attempt
      const kind = effect.kind
      clearTimeout(dialogTimer)
      dialogTimer = setTimeout(() => dispatchCommands({ type: "dialog.timed-out", attempt }), effect.timeoutMs)
      loadDialog(kind, actions).then(
        (render) => {
          dialogs[kind] = render
          dispatchCommands({ type: "dialog.loaded", attempt })
        },
        (cause: unknown) => dispatchCommands({ type: "dialog.load-failed", attempt, cause }),
      )

      return
    }

    if (effect.type === "dialog.cancel") {
      clearTimeout(dialogTimer)
      dialogTimer = undefined

      return
    }

    if (effect.type === "dialog.show") {
      const render = dialogs[effect.kind]

      if (render)
        dialog.show(
          render,
          undefined,
          effect.kind === "jump" ? jumpDialog : effect.kind === "fork" || effect.kind === "forkMessage" ? "fork" : undefined,
        )

      return
    }

    showToast({ title: formatServerError(effect.cause, language.t, language.t("common.requestFailed")) })
  }

  createEffect(
    on(
      () => actions.session.identity.sessionKey(),
      (sessionKey) => dispatchCommands({ type: "session.changed", sessionKey }),
      { defer: true },
    ),
  )
  onCleanup(() => dispatchCommands({ type: "disposed" }))

  const openDialog = (kind: SessionDialogKind) =>
    dispatchCommands({ type: "dialog.requested", kind, sessionKey: actions.session.identity.sessionKey() })

  const exportSession = () => {
    const sessionID = actions.session.identity.params.id

    if (sessionID) exporter.export({ server: server.key, sessionID })
  }

  const copySessionID = async () => {
    const sessionID = actions.session.identity.params.id

    if (!sessionID) return

    try {
      await (platform.writeClipboardText?.(sessionID) ?? navigator.clipboard.writeText(sessionID))
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("common.copied"),
        description: sessionID,
      })
    } catch (err) {
      showToast({
        variant: "error",
        title: language.t("toast.session.copyID.failed.title"),
        description: err instanceof Error ? err.message : language.t("toast.session.copyID.failed.description"),
      })
    }
  }

  // Root sessions only, as in the sidebar. Removing the session's tab moves the view to the next open session.
  const archivable = () => {
    const info = actions.session.data.info()

    return !!info && !info.parentID && info.time.archived === undefined
  }

  const unarchivable = () => {
    const info = actions.session.data.info()

    return !!info && !info.parentID && info.time.archived !== undefined
  }

  const invalidateSessionLists = () => {
    for (const queryKey of ["home-sessions", "inbox-sessions", "inbox-archived-sessions"]) {
      void queryClient.invalidateQueries({ queryKey: [queryKey, server.conn], exact: true })
    }
  }

  const unarchiveSession = async () => {
    const info = actions.session.data.info()

    if (!info || !unarchivable()) return

    try {
      await serverSDK.api.session.update({ sessionID: info.id, archived: false })
    } catch (cause) {
      showToast({ title: formatServerError(cause, language.t, language.t("common.requestFailed")) })

      return
    }

    invalidateSessionLists()
  }

  const archiveSession = async () => {
    const info = actions.session.data.info()

    if (!info || !archivable()) return

    try {
      await serverSDK.api.session.update({ sessionID: info.id, archived: true })
    } catch (cause) {
      showToast({ title: formatServerError(cause, language.t, language.t("common.requestFailed")) })

      return
    }

    invalidateSessionLists()

    notifySessionTabsRemoved({ server: server.key, directory: info.zone.directory, sessionIDs: [info.id] })
  }

  const copyZoneID = async () => {
    const zoneID = actions.session.data.info()?.zone.zone

    if (!zoneID) return

    try {
      await (platform.writeClipboardText?.(zoneID) ?? navigator.clipboard.writeText(zoneID))
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("common.copied"),
        description: zoneID,
      })
    } catch (err) {
      showToast({
        variant: "error",
        title: language.t("toast.project.copyID.failed.title"),
        description: err instanceof Error ? err.message : language.t("toast.project.copyID.failed.description"),
      })
    }
  }

  const openFile = () => openDialog("palette")

  // In the pane holding focus; the region itself, or a key a native page handed over, means the selected tab's pane.
  const focusedPane = () => {
    const pane = document.activeElement?.closest("[data-pane-content]")?.getAttribute("data-pane-content")

    return pane === "side" || pane === "split" ? pane : undefined
  }

  // With nothing left to close, ⌘W closes the side panel itself, as an editor closes the focused pane before the window.
  const closeTab = () => {
    if (actions.region.closeNewTab(focusedPane())) {
      const panel = document.getElementById("review-panel")

      // A launcher row that held focus is gone; focus stays in the panel so closing it next returns focus. Closing the
      // strip's last New tab closes the panel too, which already gave focus back.
      if (panel && actions.session.layout.view().side.opened() && !panel.contains(document.activeElement))
        panel.focus({ preventScroll: true, focusVisible: false })

      return
    }

    const tab = closableTab()

    if (tab) return actions.region.close(tab)
    actions.region.toggle()
  }

  const addSelection = () => {
    const path = activeFile()

    if (!path) return

    const range = file.selectedLines(path)

    if (!range) {
      showToast({
        title: language.t("toast.context.noLineSelection.title"),
        description: language.t("toast.context.noLineSelection.description"),
      })

      return
    }

    addSelectionToContext(path, selectionFromLines(range))
  }


  const sessionProject = () => projectSettingsKey(serverSDK.scope, actions.session.data.info()?.zone.zone)

  const autoAccepting = () => settings.permissions.autoApproves(sessionProject())

  // From a session the toggle sets this project's choice, falling back to the default when they match.
  const toggleAutoAccept = () => {
    const project = sessionProject()
    const active = !autoAccepting()

    if (!project) settings.permissions.setAutoApproveDefault(active)
    else
      settings.permissions.setAutoApproveOverride(
        project,
        active === settings.permissions.autoApproveDefault() ? undefined : active,
      )

    if (!active) {
      showToast({
        title: language.t("toast.permissions.autoaccept.off.title"),
        description: language.t("toast.permissions.autoaccept.off.description"),
      })

      return
    }

    showToast({
      title: project
        ? language.t("toast.permissions.autoaccept.project.title")
        : language.t("toast.permissions.autoaccept.on.title"),
      description: project
        ? language.t("toast.permissions.autoaccept.project.description")
        : language.t("toast.permissions.autoaccept.on.description"),
    })
  }

  const undo = actions.revert.undo
  const redo = actions.revert.redo

  const compact = () => {
    const sessionID = actions.session.identity.params.id

    if (sessionID) dispatchCommands({ type: "compact.requested", sessionID })
  }

  const fork = () => {
    if (actions.session.identity.params.id) openDialog("fork")
  }

  const openForkMessage = (input: { sessionID: string; messageID: string }) => {
    actions.forkMessageID = input.messageID
    openDialog("forkMessage")
  }

  // Every change to what the list below reads rebuilds all commands, registers every keybind again and re-renders the
  // controls that show one. The transcript changes with each message, tool update and history page, so the list reads
  // it only through values that change when a command does.
  const hasMessages = createMemo(() => actions.session.history.visibleUserMessages().length > 0)
  const canUndo = createMemo(actions.revert.canUndo)
  const canRedo = createMemo(actions.revert.canRedo)
  const blocking = createMemo(actions.background.blocking)

  const sessionCmds = () => [
    sessionCommand({
      id: "session.new",
      title: language.t("command.session.new"),
      onSelect: (source) => command.trigger("tab.new", source),
    }),
    sessionCommand({
      id: "session.undo",
      title: language.t("command.session.undo"),
      description: language.t("command.session.undo.description"),
      disabled: !canUndo(),
      onSelect: undo,
    }),
    sessionCommand({
      id: "session.redo",
      title: language.t("command.session.redo"),
      description: language.t("command.session.redo.description"),
      disabled: !canRedo(),
      onSelect: redo,
    }),
    sessionCommand({
      id: "session.compact",
      title: language.t("command.session.compact"),
      description: language.t("command.session.compact.description"),
      disabled: !actions.session.identity.params.id || !hasMessages(),
      onSelect: compact,
    }),
    sessionCommand({
      id: "session.background",
      title: language.t("command.session.background"),
      disabled: !blocking(),
      onSelect: actions.background.move,
    }),
    sessionCommand({
      id: "session.fork",
      title: language.t("command.session.fork"),
      description: language.t("command.session.fork.description"),
      disabled: !actions.session.identity.params.id || !hasMessages(),
      onSelect: fork,
    }),
    sessionCommand({
      id: "session.export",
      title: language.t("command.session.export"),
      description: language.t("command.session.export.description"),
      disabled:
        !actions.session.identity.params.id ||
        exporter.exporting({ server: server.key, sessionID: actions.session.identity.params.id }),
      onSelect: exportSession,
    }),
    sessionCommand({
      id: "session.copyID",
      title: language.t("command.session.copyID"),
      disabled: !actions.session.identity.params.id,
      onSelect: copySessionID,
    }),
    sessionCommand({
      id: "session.archive",
      title: language.t("command.session.archive"),
      disabled: !archivable() && !unarchivable(),
      onSelect: () => (unarchivable() ? unarchiveSession() : archiveSession()),
    }),
    sessionCommand({
      id: "session.unarchive",
      title: language.t("command.session.unarchive"),
      disabled: !unarchivable(),
      onSelect: unarchiveSession,
    }),
  ]

  const fileCmds = () => {
    const tab = closableTab()
    const side = actions.session.layout.view().side.opened()

    return [
      fileCommand({
        id: "file.open",
        title: language.t("command.file.open"),
        description: language.t("palette.search.placeholder"),
        onSelect: openFile,
      }),
      fileCommand({
        id: "file.close",
        title: language.t("command.tab.close"),
        hidden: !tab,
        onSelect: () => {
          if (!side) return
          closeTab()
        },
      }),
    ].filter((v) => !!v)
  }

  const projectCmds = () => [
    projectCommand({
      id: "project.copyID",
      title: language.t("command.project.copyID"),
      disabled: !actions.session.data.info()?.zone.zone,
      onSelect: copyZoneID,
    }),
  ]

  const contextCmds = () => [
    contextCommand({
      id: "context.addSelection",
      title: language.t("command.context.addSelection"),
      description: language.t("command.context.addSelection.description"),
      disabled: !canAddSelectionContext(),
      onSelect: addSelection,
    }),
  ]

  const viewCmds = () => [
    viewCommand({
      id: "side.toggle",
      title: language.t("command.review.toggle"),
      onSelect: actions.region.toggle,
    }),
    ...(actions.region.pane("bottom").keys().length > 0
      ? [
          viewCommand({
            id: "bottom.toggle",
            title: language.t("command.bottom.toggle"),
            onSelect: () => {
              const bottom = actions.session.layout.view().bottom
              bottom.setOpened(!bottom.opened())
            },
          }),
        ]
      : []),
    viewCommand({
      id: "input.focus",
      title: language.t("command.input.focus"),
      onSelect: focusInput,
    }),
  ]

  const messageCmds = () => [
    sessionCommand({
      id: "session.jumpToMessage",
      title: language.t("dialog.jump.title"),
      description: language.t("command.session.jumpToMessage.description"),
      disabled: !actions.session.identity.params.id,
      onSelect: () => openDialog("jump"),
    }),
    sessionCommand({
      id: "message.previous",
      title: language.t("command.message.previous"),
      description: language.t("command.message.previous.description"),
      disabled: !actions.session.identity.params.id,
      onSelect: () => navigateMessageByOffset(-1),
    }),
    sessionCommand({
      id: "message.next",
      title: language.t("command.message.next"),
      description: language.t("command.message.next.description"),
      disabled: !actions.session.identity.params.id,
      onSelect: () => navigateMessageByOffset(1),
    }),
  ]


  const permissionsCmds = () => [
    permissionsCommand({
      id: "permissions.autoaccept",
      title: autoAccepting()
        ? language.t("command.permissions.autoaccept.disable")
        : sessionProject()
          ? language.t("command.permissions.autoaccept.project")
          : language.t("command.permissions.autoaccept.enable"),
      disabled: false,
      onSelect: toggleAutoAccept,
    }),
  ]

  command.register("session", () => [
    ...sessionCmds(),
    ...projectCmds(),
    ...fileCmds(),
    ...contextCmds(),
    ...viewCmds(),
    ...messageCmds(),
    ...permissionsCmds(),
  ])

  return { openForkMessage }
}
