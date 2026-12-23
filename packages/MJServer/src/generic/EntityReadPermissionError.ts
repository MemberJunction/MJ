/**
 * Thrown by `ResolverBase.CheckUserReadPermissions` when the user's roles do not grant read on the
 * entity, so a resolver can tell that denial apart from the other errors the check throws (no
 * payload, an unknown user or entity) by type, never by message text.
 */
export class EntityReadPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EntityReadPermissionError';
  }
}
