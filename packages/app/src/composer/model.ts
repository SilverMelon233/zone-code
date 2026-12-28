import { ImagePreview } from "@zonecode/ui/image-preview"
import { useDialog } from "@zonecode/ui/context/dialog"
import type { Links, MountedSession } from "@zonecode/plugin/gui"
import { createComponent, createEffect, createMemo, on, onCleanup } from "solid-js"
import { Predicate } from "effect"
import { createComposerEditor, type ComposerEditorModel } from "./editor/interaction"
import { selectionFromLines, type SelectedLineRange } from "@/workspaces/files/model"
import { useComments } from "@/composer/comments"
import { useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { orderedSpeeds } from "@/providers/models/speed"
import { usePluginHost } from "@/runtime/plugin/host"
import { usePluginAttachment } from "@/runtime/plugin/host-apis"
import { usePlatform } from "@/runtime/platform/platform"
import { useZone } from "@/workspaces/zone"
import { useServer } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { readLocalImage } from "@/runtime/server/image"
import { showToast } from "@/shell/notifications/toast"
import { formatServerError } from "@/runtime/server/errors"
import { abort } from "@zonecode/util/abort"
import type { ComposerAdapter, ComposerControls, ComposerQueue } from "./adapter"
import { isAttachment } from "./prompt-parts"
import { isCommentItem } from "./state"
import type { ComposerAttachment } from "./types"
import type { PromptHistoryComment } from "./history/entry"
import { createComposerHistory } from "./history/store"
import { createComposerSubmit } from "./submit"
import { composerSubmitView } from "./machine"
import { useAttachmentDestination } from "./attachments/destination"

const NO_ATTACHMENTS: ComposerAttachment[] = []

function sameAttachments(a: readonly ComposerAttachment[], b: readonly ComposerAttachment[]) {
  if (a.length !== b.length) return false

  return a.every((item, index) => {
    const other = b[index]!

    if (
      item.type !== other.type ||
      item.id !== other.id ||
      item.filename !== other.filename ||
      item.mime !== other.mime
    )
      return false

    return item.type === "path"
      ? other.type === "path" && item.path === other.path
      : other.type === "image" && item.sourcePath === other.sourcePath
  })
}

export type ComposerModel = ComposerEditorModel & {
  readonly model: ComposerControls["model"]
}

const sendFailedTitle = {
  shell: "prompt.toast.shellSendFailed.title",
  command: "prompt.toast.commandSendFailed.title",
  prompt: "prompt.toast.promptSendFailed.title",
} as const

export function createComposerModel(adapter: ComposerAdapter, options?: { queue?: ComposerQueue }): ComposerModel {
  const sdk = useZone()
  const server = useServer()

  const available = () =>
    server.conn.type !== "plugin" || !server.conn.managed || server.ctx.sdk.connection.status() === "connected"

  const links = usePluginHost().links
  const plugins = usePluginAttachment()
  const comments = useComments()
  const dialog = useDialog()
  const command = useCommand()
  const language = useLanguage()
  const platform = usePlatform()
  const serverSDK = useServerSDK()
  const prompt = adapter.state
  let editor: HTMLDivElement | undefined
  // Editor actions write the captured store directly, rather than going through the context methods.
  createEffect(
    on(
      () => prompt.context.items(),
      (items) => prompt.quoteSource.retain(items.map((item) => item.key)),
    ),
  )
  // A path attachment's image is read through the server, which can see both local and uploaded paths.
  const pathImages = new Map<string, Promise<string | undefined>>()
  const pathImageReads = new AbortController()
  onCleanup(() => {
    abort(pathImageReads)
    pathImages.forEach((url) => void url.then((value) => value && URL.revokeObjectURL(value)))
  })

  const mode = () => prompt.mode.current()
  const history = createComposerHistory()

  const attachments = createMemo(
    () => {
      const items = prompt.current().filter(isAttachment)

      return items.length ? items : NO_ATTACHMENTS
    },
    NO_ATTACHMENTS,
    { equals: sameAttachments },
  )

  const commentCount = createMemo(() => {
    if (mode() === "shell") return 0

    return prompt.context.items().filter(isCommentItem).length
  })

  const blank = createMemo(() => {
    const text = prompt
      .current()
      .map((part) => ("content" in part ? part.content : ""))
      .join("")

    return text.trim().length === 0 && attachments().length === 0 && commentCount() === 0
  })

  const stopping = createMemo(() => adapter.working() && blank())

  const placeholder = () => {
    if (mode() === "shell") return language.t("prompt.placeholder.shell", { example: "git status" })

    if (adapter.working() || (options?.queue?.count() ?? 0) > 0)
      return language.t("ui.promptInput.placeholder.followUp")

    return language.t("ui.promptInput.placeholder.normal")
  }

  const historyComments = () => {
    const byID = new Map(comments.all().map((item) => [`${item.file}\n${item.id}`, item] as const))

    return prompt.context.items().flatMap((item) => {
      const comment = item.comment?.trim()

      if (!comment || item.type !== "file") return []
      const selection = item.commentID ? byID.get(`${item.path}\n${item.commentID}`)?.selection : undefined

      const nextSelection =
        selection ??
        (item.selection
          ? ({ start: item.selection.startLine, end: item.selection.endLine } satisfies SelectedLineRange)
          : undefined)

      if (!nextSelection) return []

      return [
        {
          id: item.commentID ?? item.key,
          path: item.path,
          selection: { ...nextSelection },
          comment,
          time: item.commentID ? (byID.get(`${item.path}\n${item.commentID}`)?.time ?? Date.now()) : Date.now(),
          origin: item.commentOrigin,
          preview: item.preview,
        } satisfies PromptHistoryComment,
      ]
    })
  }

  const restoreHistoryComments = (items: PromptHistoryComment[]) => {
    comments.replace(
      items.map((item) => ({
        id: item.id,
        file: item.path,
        selection: { ...item.selection },
        comment: item.comment,
        time: item.time,
      })),
    )
    // History records file comments only; notes and quotes stay with the draft while it is browsed.
    prompt.context.replaceComments([
      ...prompt.context.items().filter((item) => item.type !== "file"),
      ...items.map((item) => ({
        type: "file" as const,
        path: item.path,
        selection: selectionFromLines(item.selection),
        comment: item.comment,
        commentID: item.id,
        commentOrigin: item.origin,
        preview: item.preview,
      })),
    ])
  }

  const variants = createMemo(() => ["default", ...adapter.controls().model.selection.variant.list()])

  const submission = createComposerSubmit({
    adapter,
    mode,
    commands: () => undefined,
    editor: () => editor,
    queueScroll: () => requestAnimationFrame(() => editor?.scrollIntoView({ block: "nearest" })),
    addToHistory: (value, mode) => controller.addHistory(value, mode),
    removeFromHistory: (value, mode, comments) => history.remove(value, mode, mode === "shell" ? [] : comments),
    resetHistory: () => controller.resetHistory(),
    closePopover: () => controller.dispatch({ type: "popover.close" }),
    delivery: (alternate) => {
      const queue = options?.queue

      if (!queue) return "steer"

      return (alternate ? queue.alternate() : queue.delivery()) ?? "steer"
    },
    queueFirst: (inboxID) => options?.queue?.first(inboxID),
    ready: (sessionID) => plugins.ready(server.key, sessionID),
    notify: {
      missingSelection: () =>
        showToast({
          title: language.t("prompt.toast.modelAgentRequired.title"),
          description: language.t("prompt.toast.modelAgentRequired.description"),
        }),
      unqueueable: () => showToast({ title: language.t("prompt.toast.unqueueable.title") }),
      failed: (kind, error) =>
        showToast({
          title: language.t(sendFailedTitle[kind]),
          description:
            kind === "command"
              ? formatServerError(error, language.t, language.t("common.requestFailed"))
              : composerErrorMessage(language, error),
        }),
    },
    comments: {
      capture: historyComments,
      clear: comments.clear,
      remove: comments.remove,
      restore: restoreHistoryComments,
    },
    clientCommand: (text) => {
      if (mode() !== "btw" || !text.trim()) return

      const option = command.options.find((item) => item.slash === "btw" && !item.disabled)

      if (!option) return

      return async () => {
        await command.trigger(option.id, "slash", text)
      }
    },
  })

  const submitView = createMemo(() => composerSubmitView(submission.state()))

  const commentSendable = () =>
    available() && !adapter.controls().model.loading && submitView().canSubmit && !options?.queue?.undoing()

  const controller = createComposerEditor({
    store: prompt.store,
    history: {
      entries: (mode) => history.entries(mode).map((entry) => ({ prompt: entry.prompt, metadata: entry.comments })),
      add: (value, mode) => history.add(value, mode, mode === "shell" ? [] : historyComments()),
      capture: historyComments,
      // SAFETY: `entries` stores each entry's comments as its metadata, and the editor restores only metadata it read there.
      restore: (metadata) => restoreHistoryComments(metadata as PromptHistoryComment[]),
    },
    // The server narrows by the first word; the title match then needs the whole query.
    onQuoteComment: (item, comment) => prompt.context.updateComment(item.commentID, { comment }),
    quoteComment: prompt.quoteComment,
    onContextRemove(item) {
      if (item.type === "file" && item.commentID) comments.remove(item.path, item.commentID)
    },
    openAttachment(attachment, origin) {
      void controller.previewAttachment(attachment).then((src) => {
        if (src) dialog.show(() => createComponent(ImagePreview, { src, alt: attachment.filename, origin }))
      })
    },
    readImage(path) {
      const existing = pathImages.get(path)

      if (existing) return existing

      const url = readLocalImage(serverSDK.api, sdk().directory, path, pathImageReads.signal)
        .then((blob) => blob && URL.createObjectURL(blob))
        .catch(() => undefined)

      pathImages.set(path, url)
      // A failed read retries the next time the attachment shows.
      void url.then((value) => value || pathImages.delete(path))

      return url
    },
    openContext(key) {
      const item = controller.contextItem(key)

      if (item?.type === "note") {
        // The plugin that attached the note reveals its subject.
        const href = item.live?.href ?? item.href

        if (href) links.open({ href, origin: item.origin, session: plugins.current() })

        return
      }

      if (item?.type === "file") openComment(item, links, plugins.current(), comments)
    },
    onEditor(element) {
      // SAFETY: the editor's only `setEditor` call passes its editable root, a `<div>` (`editor/editor.tsx`).
      editor = element as HTMLDivElement

      if (adapter.kind === "active-session") adapter.setEditor(editor)
    },
    attachments: {
      picker: platform.openAttachmentPickerDialog,
      directory: () => sdk().directory,
      destination: useAttachmentDestination(adapter.controls),
      isDialogActive: () => !!dialog.active,
      duplicate: () => showToast({ title: language.t("prompt.toast.attachmentDuplicate.title") }),
      onUploadError: (error) =>
        showToast({
          variant: "error",
          title: language.t("prompt.toast.uploadFailed.title"),
          description: composerErrorMessage(language, error),
        }),
      onError: (error) =>
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description: error instanceof Error ? error.message : String(error),
        }),
      readClipboardImage: platform.readClipboardImage,
      getPathForFile: platform.getPathForFile,
      onDragCancel: platform.onDragCancel,
      store: platform.draftStore?.putBlob,
    },
    view: {
      placeholder,
      get mode() {
        const agents = adapter.controls().agents
        const options = [
          ...agents.options.map((name) => ({ id: `agent:${name}`, label: name })),
          { id: "mode:btw", label: language.t("composer.mode.btw") },
          { id: "mode:shell", label: language.t("composer.mode.shell") },
          { id: "mode:goal", label: language.t("composer.mode.goal") },
        ]
        const currentMode = mode()

        return {
          options: () => options,
          current: () =>
            currentMode === "btw" || currentMode === "shell" || currentMode === "goal"
              ? `mode:${currentMode}`
              : `agent:${agents.current}`,
          onSelect: (value: string) => {
            if (value === "mode:btw" || value === "mode:shell" || value === "mode:goal") {
              controller.setMode(value.slice("mode:".length) as "btw" | "shell" | "goal")

              return
            }

            if (value.startsWith("agent:")) {
              controller.setMode("normal")
              agents.select(value.slice("agent:".length))
            }
          },
        }
      },
      get agent() {
        const agents = adapter.controls().agents

        return agents.visible && agents.options.length > 0
          ? {
              options: () => adapter.controls().agents.options.map((name) => ({ id: name, label: name })),
              current: () => adapter.controls().agents.current,
              onSelect: (value: string) => adapter.controls().agents.select(value),
            }
          : undefined
      },
      variant: {
        options: () => {
          const preview = adapter.controls().model.preview

          return (preview ? ["default", ...preview.variants] : variants()).map((value) => ({ id: value, label: value }))
        },
        current: () =>
          adapter.controls().model.preview?.variant ??
          adapter.controls().model.selection.variant.current() ??
          "default",
        onSelect: (value) => {
          if (adapter.controls().model.loading) return

          adapter.controls().model.selection.variant.set(value === "default" ? undefined : value)
        },
      },
      speed: {
        options: () =>
          orderedSpeeds(adapter.controls().model.selection.speed?.list() ?? []).map((id) =>
            id === undefined ? { id: "standard", label: language.t("composer.speed.standard") } : { id, label: id },
          ),
        current: () => adapter.controls().model.selection.speed?.current() ?? "standard",
        onSelect: (value) => {
          if (adapter.controls().model.loading) return

          adapter.controls().model.selection.speed?.set(value === "standard" ? undefined : value)
        },
      },
      submit: {
        available,
        stopping,
        held: () => submitView().held,
        busy: () => submitView().busy,
        canSubmit: () => submitView().canSubmit,
        working: adapter.working,
        queue: options?.queue,
        quote:
          adapter.kind === "active-session"
            ? {
                available: commentSendable,
                delivery: () => (adapter.working() ? (options?.queue?.alternate() ?? "steer") : undefined),
                onSubmit: submission.submitComment,
              }
            : undefined,
        comment:
          adapter.kind === "active-session"
            ? {
                available: commentSendable,
                delivery: () => (adapter.working() ? (options?.queue?.delivery() ?? "steer") : undefined),
                onSubmit: (key: string, comment: string) =>
                  submission.submitComment(key, comment, { alternate: false }),
              }
            : undefined,
        onSubmit: (submitOptions) => {
          if (!available()) return
          const queue = options?.queue

          if (queue?.undoing()) return

          // Confirming an edit re-admits the queued prompt instead of sending
          // the composer value as a new prompt. Enter keeps it queued in
          // place; the alternate action sends it as a steer.
          if (queue?.editing()) {
            queue.confirmEdit(submitOptions?.alternate ? "steer" : "queue")

            return
          }

          // With no draft to send, the explicit alternate shortcut acts on the next queued prompt.
          // Plain Enter, touch's primary send and an empty shell composer still do nothing.
          if (submitOptions?.alternate && mode() === "normal" && blank()) {
            if (adapter.working() && submitView().canSubmit && prompt.context.items().length === 0) queue?.steerFirst()

            return
          }

          void submission.submit(new Event("submit"), submitOptions)
        },
        onStop: () => void submission.stop(),
      },
    },
  })

  Object.defineProperty(controller, "model", { get: () => adapter.controls().model })

  command.register("composer-editor", () => [
    {
      id: "file.attach",
      title: language.t("prompt.action.attachFile"),
      category: language.t("command.category.file"),
      editable: true,
      disabled: mode() !== "normal",
      onSelect: () => controller.attach(),
    },
    {
      id: "prompt.mode.toggle",
      title: language.t("command.prompt.mode.toggle"),
      category: language.t("command.category.session"),
      onSelect: () => void controller.dispatch({ type: mode() === "normal" ? "mode.shell" : "mode.normal" }),
    },
    {
      id: "prompt.mode.shell",
      title: language.t("command.prompt.mode.shell"),
      category: language.t("command.category.session"),
      disabled: mode() === "shell",
      onSelect: () => void controller.dispatch({ type: "mode.shell" }),
    },
    {
      id: "prompt.mode.normal",
      title: language.t("command.prompt.mode.normal"),
      category: language.t("command.category.session"),
      disabled: mode() === "normal",
      onSelect: () => void controller.dispatch({ type: "mode.normal" }),
    },
    {
      id: "prompt.stop",
      title: language.t("command.prompt.stop"),
      category: language.t("command.category.session"),
      disabled: !adapter.working() && !submitView().held,
      onSelect: () => void submission.stop(),
    },
  ])

  // SAFETY: the `model` getter defined on the controller above completes `ComposerModel`.
  return controller as ComposerModel
}

function composerErrorMessage(language: ReturnType<typeof useLanguage>, cause: unknown) {
  if (Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)) return cause.message

  if (
    Predicate.hasProperty(cause, "data") &&
    Predicate.hasProperty(cause.data, "message") &&
    Predicate.isString(cause.data.message) &&
    cause.data.message
  )
    return cause.data.message

  return language.t("common.requestFailed")
}

function openComment(
  item: { path: string; commentID?: string; commentOrigin?: "review" | "file" },
  links: Links,
  session: MountedSession | undefined,
  comments: ReturnType<typeof useComments>,
) {
  if (!item.commentID) return
  // The plugin that owns the comment's origin reveals it (the review diff or a file tab), keeping the conversation.
  // It opens first, so a preview it replaces unmounts before the request, which then waits for the view to answer.
  links.open({ href: item.path, origin: item.commentOrigin, exact: true, background: true, session })
  comments.open({ file: item.path, id: item.commentID })
}
