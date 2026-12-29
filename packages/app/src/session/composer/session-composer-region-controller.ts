import type { Accessor } from "solid-js"
import type { SessionRequestModel } from "../requests/model"

export function createSessionComposerRegionController(input: {
  state: SessionRequestModel
  centered: Accessor<boolean>
  onResponseSubmit: () => void
  focusPrompt: () => void
  setPromptRef: (el: HTMLDivElement) => void
  setDockRef: (el: HTMLDivElement) => void
}) {
  return {
    state: input.state,
    centered: input.centered,
    onResponseSubmit: input.onResponseSubmit,
    focusPrompt: input.focusPrompt,
    setPromptRef: input.setPromptRef,
    setDockRef: input.setDockRef,
    child: () => false,
    showComposer: () => !input.state.blocked(),
  }
}

export type SessionComposerRegionController = ReturnType<typeof createSessionComposerRegionController>
