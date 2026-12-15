import type { BaseEntity, IEntityDataProvider, IMetadataProvider } from '@memberjunction/core';

/** A provider that can begin an entity transaction. */
export type TransactableProvider = IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>;

function isTransactable(provider: IMetadataProvider): provider is TransactableProvider {
    return 'BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function';
}

/** The provider when it can begin an entity transaction, else null (the work then runs without one). */
export function TransactionProviderOf(provider: IMetadataProvider): TransactableProvider | null {
    return isTransactable(provider) ? provider : null;
}

/** Saves the entity and throws with the complete save message when it fails. */
export async function SaveOrThrow(entity: Pick<BaseEntity, 'Save' | 'LatestResult'>, what: string): Promise<void> {
    if (!(await entity.Save())) throw new Error(`Could not save the ${what}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
}
