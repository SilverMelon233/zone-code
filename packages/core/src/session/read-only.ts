export const READ_ONLY_METADATA_KEY = "readOnly"

export const readOnlyMetadata = (metadata: Record<string, unknown> | undefined, agent: string) =>
  agent === "plan" || metadata?.[READ_ONLY_METADATA_KEY] === true

export const withReadOnlyMetadata = (metadata: Readonly<Record<string, any>> | undefined): Record<string, any> =>
  metadata?.[READ_ONLY_METADATA_KEY] === true ? { ...metadata } : { ...(metadata ?? {}), [READ_ONLY_METADATA_KEY]: true }
