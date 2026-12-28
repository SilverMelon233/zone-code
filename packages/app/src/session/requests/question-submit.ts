// Grows the custom answer's field to its lines, up to the height its styles cap it at, where it scrolls.
export function fitCustomAnswer(field: HTMLTextAreaElement) {
  field.style.height = "auto"
  field.style.height = `${field.scrollHeight}px`
}
