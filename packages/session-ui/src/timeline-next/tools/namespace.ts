export function splitToolNamespace(name: string): { namespace: string; method: string } | undefined {
  const dot = name.indexOf(".")
  if (dot <= 0 || dot === name.length - 1) return undefined
  return { namespace: name.slice(0, dot), method: name.slice(dot + 1) }
}
