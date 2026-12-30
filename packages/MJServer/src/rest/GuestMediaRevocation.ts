import { EventEmitter } from 'node:events';
import { NormalizeUUID } from '@memberjunction/global';
import type { IMetadataProvider } from '@memberjunction/core';
import type { AssetBinding } from '../artifactHosting/ArtifactSnapshotSigner.js';
import type { MediaAccessSessionContext } from './MediaAccessKeys.js';

// Only active transfers subscribe. Guest grants never enter the ordinary permission cache.
const revocations = new EventEmitter();
revocations.setMaxListeners(0);

export function OnGuestMediaRevoked(inviteID: string, stop: () => void): () => void {
    const key = NormalizeUUID(inviteID);
    revocations.once(key, stop);
    return () => revocations.off(key, stop);
}

export function InvalidateGuestMedia(inviteID: string): void {
    revocations.emit(NormalizeUUID(inviteID));
}

type GuestVerifier = (provider: IMetadataProvider, session: MediaAccessSessionContext, fileID: string) => Promise<AssetBinding | null>;
let verifier: GuestVerifier | undefined;

/** Avoid a circular import between the pre-auth media route and Magic Link initialization. */
export function RegisterGuestMediaVerifier(verify: GuestVerifier): void { verifier = verify; }

export async function VerifyGuestMedia(provider: IMetadataProvider, session: MediaAccessSessionContext, fileID: string): Promise<AssetBinding | null> {
    return verifier ? verifier(provider, session, fileID) : null;
}
