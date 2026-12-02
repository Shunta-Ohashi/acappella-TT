const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

export const normalizeLiveTimetableUuid = (value: unknown): string | undefined =>
  typeof value === 'string' && uuidPattern.test(value)
    ? value.toLowerCase()
    : undefined
