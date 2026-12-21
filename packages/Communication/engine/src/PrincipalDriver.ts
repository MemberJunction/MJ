import { BaseCommunicationPrincipal, CommunicationEngineBase } from '@memberjunction/communication-types';
import type { MJCommunicationPrincipalEntity } from '@memberjunction/core-entities';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';

/**
 * ClassFactory key of a principal's driver; the metadata-only default when the row is missing or names
 * none. A blank key must not reach the factory, which reads it as "any driver will do" and answers with
 * the one that was registered last.
 */
export function PrincipalDriverClass(principal: Pick<MJCommunicationPrincipalEntity, 'DriverClass'> | undefined): string {
  return principal?.DriverClass?.trim() || 'DefaultCommunicationPrincipal';
}

/**
 * A new driver for the entity's active principal.
 * @throws when the driver class is not registered in this process.
 */
export function CreatePrincipalDriver(entityID: string): BaseCommunicationPrincipal | undefined {
  const principal = CommunicationEngineBase.Instance.Principals.find(
    (p) => p.Status === 'Active' && UUIDsEqual(p.EntityID, entityID),
  );
  return MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationPrincipal>(
    BaseCommunicationPrincipal,
    PrincipalDriverClass(principal),
  );
}
