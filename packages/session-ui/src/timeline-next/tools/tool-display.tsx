import { useI18n } from "@zonecode/ui/context/i18n"
import { createMemo, Match, Show, splitProps, Switch, type Component } from "solid-js"
import { Dynamic } from "solid-js/web"
import { GenericTool } from "../../components/basic-tool"
import { useData } from "../../context"
import { stoppedShell } from "../../tools/run-machine"
import {
  sessionLink,
  toolDisplayError,
  toolErrorSubtitle,
  toolInput,
  toolMetadata,
  ToolRegistry,
  type ToolProps,
} from "../../tools/tool-renderer"
import { ToolResultImages, type ToolImage } from "../../tools/tool-result-images"
import { ErrorCard } from "./error-card"
import { GlobTool, GrepTool, ListTool, WebFetchTool, WebSearchTool } from "./explore"
import { PatchTool } from "./patch"
import { isCancelledSecretError, SecretRequestTool } from "../../tools/secret"
import { ShellTool } from "./shell"
import { splitToolNamespace, McpTool } from "./mcp-tools"

/** The tools the New timeline draws its own way. Every other tool draws as it does in the current timeline. */
const tools = new Map<string, Component<ToolProps>>([
  ["list", ListTool],
  ["glob", GlobTool],
  ["grep", GrepTool],
  ["webfetch", WebFetchTool],
  ["websearch", WebSearchTool],
  ["shell", ShellTool],
  ["patch", PatchTool],
  ["request_secret", SecretRequestTool],
])

/**
 * One call. A call that failed shows as an error card. One the user stopped (`stopped`, from the rules) shows as one
 * that ran does, a shell saying it was stopped on its row. `tool` is the tool's current name, from the rules.
 */
export function ToolDisplay(
  props: ToolProps & {
    id: string
    error?: string
    stopped?: boolean
    /** Images the call returned. A group of calls shows its calls' images itself. */
    images?: readonly ToolImage[]
    /** Drawn inside a group, which shows the call's MCP App itself. */
    grouped?: boolean
  },
) {
  const [, toolProps] = splitProps(props, ["grouped"])
  const data = useData()
  const i18n = useI18n()

  if (toolProps.tool === "todowrite") return null

  const hideQuestion = () =>
    toolProps.tool === "question" && (toolProps.status === "streaming" || toolProps.status === "running")

  const taskId = createMemo(() => {
    if (props.tool !== "subagent") return undefined

    return toolMetadata(props.metadata).sessionID || undefined
  })

  const taskHref = createMemo(() => sessionLink(taskId(), data.sessionHref))

  const taskSubtitle = createMemo(() => {
    if (props.tool !== "subagent") return undefined

    return toolInput(props.input).description || taskId()
  })

  const errorSubtitle = createMemo(() => toolErrorSubtitle(props, i18n))
  const error = createMemo(() => toolDisplayError(props))
  const stopped = createMemo(() => stoppedShell({ ...props, metadata: toolMetadata(props.metadata) }))

  const render = createMemo(
    () =>
      tools.get(toolProps.tool) ??
      (splitToolNamespace(toolProps.tool) ? McpTool : undefined) ??
      ToolRegistry.render(toolProps.tool) ??
      GenericTool,
  )

  return (
    <Show when={!hideQuestion()}>
      <div data-component="tool-part-wrapper" data-timeline-part-id={toolProps.id}>
        <Switch>
          <Match when={stopped()}>
            {(stopped) => <Dynamic component={render()} {...toolProps} output={stopped().output} />}
          </Match>
          <Match when={toolProps.stopped}>
            {/* A call the user stopped ran rather than failed. */}
            <Dynamic
              component={render()}
              {...toolProps}
              error={undefined}
              metadata={toolProps.tool === "shell" ? { ...toolProps.metadata, interrupted: true } : toolProps.metadata}
            />
          </Match>
          <Match when={error()}>
            {(error) => {
              if (toolProps.tool === "request_secret" && isCancelledSecretError(toolProps.metadata, error())) {
                return <SecretRequestTool {...toolProps} />
              }

              if (toolProps.tool === "question" && error().replace("Error: ", "").includes("dismissed this question")) {
                return (
                  <div style="width: 100%; display: flex; justify-content: flex-end;">
                    <span class="text-13-regular text-v2-text-text-faint cursor-default">
                      {i18n.t("ui.messagePart.questions.dismissed")}
                    </span>
                  </div>
                )
              }

              return (
                <ErrorCard
                  tool={toolProps.tool}
                  error={error()}
                  defaultOpen={toolProps.defaultOpen}
                  open={toolProps.open}
                  onOpenChange={toolProps.onOpenChange}
                  subtitle={taskSubtitle() ?? errorSubtitle()}
                  href={taskHref()}
                  onSubtitleClick={(event) => {
                    if (!data.navigateToSession) return

                    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                    const id = taskId()

                    if (!id) return
                    event.preventDefault()
                    data.navigateToSession(id)
                  }}
                />
              )
            }}
          </Match>
          <Match when={true}>
            <Dynamic component={render()} {...toolProps} />
          </Match>
        </Switch>
        <ToolResultImages images={toolProps.images ?? []} onContentRendered={toolProps.onContentRendered} />
      </div>
    </Show>
  )
}
