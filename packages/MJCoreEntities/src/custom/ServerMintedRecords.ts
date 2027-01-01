import { BaseEntity } from '@memberjunction/core';

/**
 * Module-private set of credential entity instances minted by trusted server services
 * (for example, `APIKeyEngine.CreateAPIKey` and `MagicLinkService.CreateInvite`).
 *
 * Stamps are bound to a single object reference and consumed on the first create/validation
 * check so generic GraphQL/REST `Create*` mutations cannot forge raw credential hashes.
 */
const serverMintedCredentials = new WeakSet<BaseEntity>();

/**
 * Marks a newly constructed credential entity instance as server-minted so its
 * server-side entity subclass permits creation.
 */
export function MarkServerMintedCredential(entity: BaseEntity): void {
  serverMintedCredentials.add(entity);
}

/**
 * Consumes and returns whether the given entity instance carries a server mint stamp.
 * Single-use: removes the stamp immediately upon returning `true`.
 */
export function ConsumeServerMintedCredential(entity: BaseEntity): boolean {
  if (!serverMintedCredentials.has(entity)) {
    return false;
  }
  serverMintedCredentials.delete(entity);
  return true;
}

/**
 * Non-destructively checks whether the given entity instance currently carries a server mint stamp.
 * Used during `ValidateAsync` before `Save` consumes the stamp on commit.
 */
export function HasServerMintedCredential(entity: BaseEntity): boolean {
  return serverMintedCredentials.has(entity);
}
