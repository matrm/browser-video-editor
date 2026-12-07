let nextId = 0;

/** Returns a new identifier with the given prefix, unique within the session. */
export function createId(prefix: string): string {
	nextId += 1;
	return `${prefix}-${nextId}`;
}
