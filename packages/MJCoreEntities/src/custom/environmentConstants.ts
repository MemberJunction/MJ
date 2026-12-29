/**
 * The default environment ID for MemberJunction (`MJ: Environments.ID`).
 *
 * Kept in a zero-dependency constants module so engines (such as `ConversationEngine`)
 * and `MJEnvironmentEntityExtended.DefaultEnvironmentID` share a single source of truth
 * without pulling the generated `entity_subclasses` module into lightweight import graphs.
 */
export const DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';
