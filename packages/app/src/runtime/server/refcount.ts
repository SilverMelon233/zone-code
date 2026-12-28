import { onCleanup } from "solid-js"

export function createRefCountMap<T, K = string>(
  create: (key: K) => T,
  remove?: (key: K) => void,
  identity: (key: K) => string = (key) => key as string,
) {
  const items = new Map<string, T>()
  const refCounts = new Map<string, number>()

  return (key: K) => {
    const id = identity(key)
    onCleanup(() => {
      refCounts.set(id, (refCounts.get(id) ?? 0) - 1)

      if (refCounts.get(id) === 0) {
        remove?.(id as K)
        items.delete(id)
        refCounts.delete(id)
      }
    })

    const cached = items.get(id)

    if (cached) {
      refCounts.set(id, (refCounts.get(id) ?? 0) + 1)

      return cached
    }

    const item = create(key)
    items.set(id, item)
    refCounts.set(id, 1)

    return item
  }
}
