type Key = Pick<KeyboardEvent, "key" | "keyCode" | "repeat" | "altKey" | "shiftKey" | "isComposing">

// What an Enter does in the question dock: `submit` moves on, `select` picks the highlighted answer, or in the custom
// answer starts a new line. Shift+Enter selects.
export function questionEnter(event: Key): "submit" | "select" | undefined {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.altKey) return

  return event.shiftKey ? "select" : "submit"
}
