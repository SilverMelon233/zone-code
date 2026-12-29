import type { Model } from "@zonecode/schema/model"

export interface ModelTools {
  readonly hidden: Set<string>
  readonly direct: Set<string>
}

export function modelTools(input: { readonly model?: Model.Info; readonly websearch: boolean }): ModelTools {
  const hidden = new Set<string>()
  if (!input.websearch) hidden.add("websearch")

  // Every model edits with patch; edit and write are hidden so file changes follow one tool.
  hidden.add("edit")
  hidden.add("write")

  return { hidden, direct: new Set<string>() }
}
