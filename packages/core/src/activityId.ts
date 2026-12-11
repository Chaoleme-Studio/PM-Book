/** Create an identity for a new, independently editable activity. */
export function createActivityId(): string {
  return `ACT-${globalThis.crypto.randomUUID()}`;
}

/** Give a newly created child record an identity independent of its content. */
export function createChildId(prefix: string): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}
