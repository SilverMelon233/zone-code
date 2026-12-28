const stoppingCounts = new Map<string, number>()

export function markStopping(sessionID: string) {
  stoppingCounts.set(sessionID, (stoppingCounts.get(sessionID) ?? 0) + 1)
}

export function unmarkStopping(sessionID: string) {
  const count = stoppingCounts.get(sessionID) ?? 0
  if (count <= 1) {
    stoppingCounts.delete(sessionID)
    return
  }
  stoppingCounts.set(sessionID, count - 1)
}

export function isStopping(sessionID: string) {
  return (stoppingCounts.get(sessionID) ?? 0) > 0
}
