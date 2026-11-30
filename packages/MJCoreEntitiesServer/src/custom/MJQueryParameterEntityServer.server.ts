import {
    BaseEntity,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
} from '@memberjunction/core';
import { MJQueryParameterEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJQueryEntityServer } from './MJQueryEntityServer.server';

interface StoredQueryParameterDefinition {
    QueryID: string | null;
    Name: string | null;
    Type: MJQueryParameterEntity['Type'] | null;
    IsRequired: boolean | null;
    ValidationFilters: string | null;
    IsServerSet: boolean | null;
}

/**
 * Server-side subclass for `MJ: Query Parameters`.
 *
 * Finding 62 (D55): before a direct save or delete changes a parameter contract field of an
 * `Approved` parent query with no fingerprint on record, records the parent query's pre-write
 * stored definition fingerprint first so the edited query evaluates `Stale`.
 *
 * After a direct save or delete completes, re-stamps the parent query's `DefinitionFingerprint`
 * when the parent is not mid-save in this process.
 */
@RegisterClass(BaseEntity, 'MJ: Query Parameters')
export class MJQueryParameterEntityServer extends MJQueryParameterEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            await this.recordParentPreEditFingerprintIfNeededAsync();
        }
        const saveResult = await super.Save(options);
        if (!saveResult) {
            return false;
        }
        if (!options?.ReplayOnly) {
            await this.restampParentFingerprintAsync(this.QueryID);
        }
        return true;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const affectedQueryID = !options?.ReplayOnly ? await this.resolveQueryIDForDeleteAsync() : null;
        if (affectedQueryID && !MJQueryEntityServer.IsSaveInProgress(affectedQueryID)) {
            await MJQueryEntityServer.RecordMissingApprovedFingerprintIfNeededAsync(
                [affectedQueryID],
                this.ProviderToUse,
                this.ContextCurrentUser,
            );
        }
        if (!await super.Delete(options)) {
            return false;
        }
        if (!options?.ReplayOnly) {
            await this.restampParentFingerprintAsync(affectedQueryID ?? this.QueryID);
        }
        return true;
    }

    private async recordParentPreEditFingerprintIfNeededAsync(): Promise<void> {
        const candidateQueryIDs = (await this.resolvePreEditCandidateQueryIDsAsync())
            .filter(id => !MJQueryEntityServer.IsSaveInProgress(id));
        if (candidateQueryIDs.length === 0) {
            return;
        }
        await MJQueryEntityServer.RecordMissingApprovedFingerprintIfNeededAsync(
            candidateQueryIDs,
            this.ProviderToUse,
            this.ContextCurrentUser,
        );
    }

    private async resolvePreEditCandidateQueryIDsAsync(): Promise<string[]> {
        if (!this.IsSaved) {
            return this.QueryID ? [this.QueryID] : [];
        }
        const stored = await this.readStoredDefinitionAsync();
        if (!stored) {
            return this.QueryID ? [this.QueryID] : [];
        }
        const changed =
            !UUIDsEqual(this.QueryID, stored.QueryID) ||
            (this.Name ?? '') !== (stored.Name ?? '') ||
            this.Type !== stored.Type ||
            Boolean(this.IsRequired) !== Boolean(stored.IsRequired) ||
            (this.ValidationFilters ?? '') !== (stored.ValidationFilters ?? '') ||
            Boolean(this.IsServerSet) !== Boolean(stored.IsServerSet);
        if (!changed) {
            return [];
        }
        return [stored.QueryID, this.QueryID].filter((id): id is string => Boolean(id));
    }

    private async resolveQueryIDForDeleteAsync(): Promise<string | null> {
        if (this.QueryID?.trim()) {
            return this.QueryID;
        }
        const stored = await this.readStoredDefinitionAsync();
        return stored?.QueryID ?? null;
    }

    private async readStoredDefinitionAsync(): Promise<StoredQueryParameterDefinition | null> {
        if (!this.ID || !this.RunViewProviderToUse) {
            return null;
        }
        const filter = this.PrimaryKey?.ToWhereClause() || `ID='${EscapeSQLString(this.ID)}'`;
        const res = await this.RunViewProviderToUse.RunView<StoredQueryParameterDefinition>(
            {
                EntityName: 'MJ: Query Parameters',
                ExtraFilter: filter,
                Fields: ['QueryID', 'Name', 'Type', 'IsRequired', 'ValidationFilters', 'IsServerSet'],
                ResultType: 'simple',
                BypassCache: true,
            },
            this.ContextCurrentUser,
        );
        return res.Success && res.Results?.length ? res.Results[0] : null;
    }

    private async restampParentFingerprintAsync(queryID: string | null | undefined): Promise<void> {
        if (!queryID || MJQueryEntityServer.IsSaveInProgress(queryID)) {
            return;
        }
        const provider = this.ProviderToUse;
        if (!(provider instanceof DatabaseProviderBase)) {
            return;
        }
        try {
            const query = await provider.GetEntityObject<MJQueryEntityServer>('MJ: Queries', this.ContextCurrentUser);
            if (query instanceof MJQueryEntityServer && await query.Load(queryID)) {
                await query.RestampDefinitionFingerprintAsync();
            }
        } catch (e) {
            LogError(`[MJQueryParameterEntityServer] The fingerprint of query ${queryID} could not be re-stamped after QueryParameter ${this.ID} changed:`, e);
        }
    }
}
