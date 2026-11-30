import {
    BaseEntity,
    DatabasePlatform,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
    LogStatus,
} from '@memberjunction/core';
import { MJQuerySQLEntity, QueryEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJQueryEntityServer } from './MJQueryEntityServer.server';

interface StoredQuerySQLDefinition {
    QueryID: string | null;
    SQLDialectID: string | null;
    SQL: string | null;
}

/**
 * Server-side subclass for MJ: Query SQLs.
 *
 * After a QuerySQL record is saved, if its dialect matches the platform of the provider it was
 * saved through, the parent query is re-extracted from this variant's SQL. This handles the
 * ordering where a metadata push creates the parent query first (its extraction reads the base
 * SQL) and its dialect variants after.
 *
 * Any other save or delete re-stamps the parent's `DefinitionFingerprint`, which covers every
 * dialect row: for the same ordering, the parent's own stamp was taken before this row was written.
 * A row written during its parent's save is left to that save, which stamps last.
 *
 * Finding 62 (D55): before a direct save or delete changes a dialect variant of an `Approved`
 * parent query with no fingerprint on record, the pre-write stored definition's marked fingerprint
 * is recorded on the parent first so the edited query evaluates `Stale`.
 *
 * The parent is read from the database on this record's provider, never from QueryEngine's cache:
 * inside a transaction (an atomic metadata push) the cache does not yet hold a parent saved earlier
 * in the same transaction, or holds it with its old SQL. The variant's own SQL is passed to the
 * re-extraction for the same reason.
 */
@RegisterClass(BaseEntity, 'MJ: Query SQLs')
export class MJQuerySQLEntityServer extends MJQuerySQLEntity {
    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            await this.recordParentPreEditFingerprintIfNeededAsync();
        }
        const saveResult = await super.Save(options);
        if (!saveResult) {
            return false;
        }

        let extracted = false;
        try {
            extracted = await this.triggerParentExtractionIfDialectMatches(options?.SkipEntityAIActions === true);
        } catch (e) {
            // Non-fatal — the QuerySQL record saved successfully, extraction
            // is a side effect that can be retried by re-saving the record.
            LogError(`[MJQuerySQLEntityServer] Post-save extraction failed for QuerySQL ${this.ID}:`, e);
        }
        // A re-extraction saves the parent, which stamps its fingerprint.
        if (!extracted) await this.restampParentFingerprintAsync();

        return true;
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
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
        await this.restampParentFingerprintAsync(affectedQueryID ?? this.QueryID);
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
            !UUIDsEqual(this.SQLDialectID, stored.SQLDialectID) ||
            (this.SQL ?? '') !== (stored.SQL ?? '');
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

    private async readStoredDefinitionAsync(): Promise<StoredQuerySQLDefinition | null> {
        if (!this.ID || !this.RunViewProviderToUse) {
            return null;
        }
        const filter = this.PrimaryKey?.ToWhereClause() || `ID='${EscapeSQLString(this.ID)}'`;
        const res = await this.RunViewProviderToUse.RunView<StoredQuerySQLDefinition>(
            {
                EntityName: 'MJ: Query SQLs',
                ExtraFilter: filter,
                Fields: ['QueryID', 'SQLDialectID', 'SQL'],
                ResultType: 'simple',
                BypassCache: true,
            },
            this.ContextCurrentUser,
        );
        return res.Success && res.Results?.length ? res.Results[0] : null;
    }

    /**
     * Brings the parent's `DefinitionFingerprint` in line with its rows as now stored, unless the
     * parent is mid-save in this process (that save stamps last). Non-fatal: this record is already
     * written, and the next save of the parent stamps again.
     */
    private async restampParentFingerprintAsync(queryID: string | null | undefined = this.QueryID): Promise<void> {
        if (!queryID || MJQueryEntityServer.IsSaveInProgress(queryID)) {
            return;
        }
        try {
            const parentQuery = await this.loadParentQueryAsync(queryID);
            await parentQuery?.RestampDefinitionFingerprintAsync();
        } catch (e) {
            LogError(`[MJQuerySQLEntityServer] The fingerprint of query ${queryID} could not be re-stamped after QuerySQL ${this.ID} changed:`, e);
        }
    }

    /** The platform of the provider this record saves through. */
    private get platform(): DatabasePlatform {
        const provider = this.ProviderToUse;
        return provider instanceof DatabaseProviderBase ? provider.PlatformKey : 'sqlserver';
    }

    /** Re-extracts the parent from this variant's SQL when it is the platform's dialect; true when it did. */
    private async triggerParentExtractionIfDialectMatches(skipAIEnrichment: boolean): Promise<boolean> {
        if (!this.SQL || this.SQL.trim().length === 0 || !await this.isDialectForPlatformAsync(this.platform)) {
            return false;
        }
        const parentQuery = await this.loadParentQueryAsync();
        if (!parentQuery?.SQL || parentQuery.SQL.trim().length === 0) {
            return false;
        }
        LogStatus(`[MJQuerySQLEntityServer] Triggering re-extraction on "${parentQuery.Name}" — dialect variant saved for ${this.platform}`);
        await parentQuery.RerunExtraction(skipAIEnrichment, this.SQL);
        return true;
    }

    /**
     * Whether this record's dialect is the given platform's. Dialects are seed metadata, so the
     * cached list is used; QueryEngine is loaded first in a CLI or sync process that has not.
     */
    private async isDialectForPlatformAsync(platform: DatabasePlatform): Promise<boolean> {
        if (!QueryEngine.Instance.Loaded) {
            await QueryEngine.Instance.Config(false, this.ContextCurrentUser);
        }
        const dialect = QueryEngine.Instance.SQLDialects.find(d => UUIDsEqual(d.ID, this.SQLDialectID));
        return dialect?.PlatformKey === platform;
    }

    /** The parent query as stored now, read on this record's provider (inside its transaction, if any). */
    private async loadParentQueryAsync(queryID: string = this.QueryID): Promise<MJQueryEntityServer | null> {
        const provider = this.ProviderToUse;
        if (!(provider instanceof DatabaseProviderBase)) {
            return null;
        }
        const query = await provider.GetEntityObject<MJQueryEntityServer>('MJ: Queries', this.ContextCurrentUser);
        if (!(query instanceof MJQueryEntityServer) || !await query.Load(queryID)) {
            LogError(`[MJQuerySQLEntityServer] Parent query ${queryID} could not be loaded for re-extraction`);
            return null;
        }
        return query;
    }
}
