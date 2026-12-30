import { BaseEntity, DatabaseProviderBase, IEntityDataProvider, EntityDeleteOptions, EntitySaveOptions, LogError, IMetadataProvider, UserInfo, ValidationErrorInfo, ValidationErrorType, ValidationResult } from "@memberjunction/core";
import { MJTemplateContentEntity, MJTemplateParamEntity } from "@memberjunction/core-entities";
import { RegisterClass, UUIDSet, UUIDsEqual } from "@memberjunction/global";
import { RunTemplateExtractionPipeline } from "./template-extraction";
import type { MergedTemplateParameter } from "./template-extraction";
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

const WRITE_REFUSAL = 'Template content writes require write permission on MJ: Template Contents.';

function permissionAllowsTemplateWrite(
    perms: { CanCreate?: boolean; CanUpdate?: boolean; CanDelete?: boolean } | null | undefined,
    operation?: 'create' | 'update' | 'delete'
): boolean {
    if (!perms) return false;
    if (operation === 'create') return perms.CanCreate === true;
    if (operation === 'update') return perms.CanUpdate === true;
    if (operation === 'delete') return perms.CanDelete === true;
    return perms.CanCreate === true || perms.CanUpdate === true;
}

// Honor MJ's entity permission metadata on `MJ: Template Contents` for non-UI roles (built-in
// Developer / Agent Administrator / Integration and any custom role explicitly granted write
// permission), while refusing grants that come solely from the shipped `UI` role.
export function CanWriteTemplateContent(
    user: UserInfo | undefined,
    provider: IMetadataProvider,
    operation?: 'create' | 'update' | 'delete'
): boolean {
    if (!user?.ID?.trim() || user.IsActive === false) return false;
    if (CallerIsOwner(user)) return true;
    const entity = typeof provider?.EntityByName === 'function'
        ? provider.EntityByName('MJ: Template Contents')
        : undefined;
    if (entity) {
        // First evaluate full effective permissions so explicit Deny rows and API key scopes apply.
        if (!permissionAllowsTemplateWrite(entity.GetUserPermisions(user), operation)) return false;

        const uiRoleIDs = new UUIDSet(
            (provider?.Roles ?? [])
                .filter(role => role.Name?.trim().toLowerCase() === 'ui' && !!role.ID)
                .map(role => role.ID)
        );
        const nonUIRoles = (user.UserRoles ?? []).filter(ur => {
            const roleName = ur.Role?.trim().toLowerCase();
            if (roleName === 'ui') return false;
            if (ur.RoleID && uiRoleIDs.Has(ur.RoleID)) return false;
            return true;
        });
        if (nonUIRoles.length === 0) return false;

        const nonUIUser = Object.assign(
            Object.create(Object.getPrototypeOf(user) as object | null),
            user,
            { UserRoles: nonUIRoles }
        ) as UserInfo;
        return permissionAllowsTemplateWrite(entity.GetUserPermisions(nonUIUser), operation);
    }
    const assigned = new UUIDSet((user.UserRoles ?? []).map(role => role.RoleID));
    return (provider?.Roles ?? []).some(role => {
        const name = role.Name?.trim().toLowerCase();
        return (name === 'developer' || name === 'agent administrator') && !!role.ID && assigned.Has(role.ID);
    });
}

const ENTITY_BOUND_PARAM_TYPES = new Set<MJTemplateParamEntity['Type']>(['Entity', 'Record']);

/**
 * Applies an extracted template parameter's properties onto an existing
 * `MJ: Template Params` row while preserving explicit entity bindings
 * (`Type === 'Entity'` or `'Record'`) that AST extraction cannot infer.
 *
 * For example, `{% for f in QueryFields %}` is parsed as `'Array'`, but an
 * EntityDocument template declares `QueryFields` as `Type = 'Entity'` with
 * `EntityID` and `LinkedParameterField`. Re-extracting on template save must
 * not downgrade its `Type` or overwrite its curated `Description`.
 *
 * @returns `true` if any field on `existingParam` was modified and needs saving.
 */
export function ApplyExtractedTemplateParamUpdates(
    existingParam: Pick<MJTemplateParamEntity, 'Type' | 'IsRequired' | 'DefaultValue' | 'Description'>,
    extractedParam: MergedTemplateParameter
): boolean {
    const preserveEntityBinding = ENTITY_BOUND_PARAM_TYPES.has(existingParam.Type);
    let hasChanges = false;

    if (!preserveEntityBinding && existingParam.Type !== extractedParam.type) {
        existingParam.Type = extractedParam.type;
        hasChanges = true;
    }
    if (existingParam.IsRequired !== extractedParam.isRequired) {
        existingParam.IsRequired = extractedParam.isRequired;
        hasChanges = true;
    }
    if (existingParam.DefaultValue !== extractedParam.defaultValue) {
        existingParam.DefaultValue = extractedParam.defaultValue;
        hasChanges = true;
    }
    const hasExistingDescription = Boolean(existingParam.Description && existingParam.Description.trim().length > 0);
    if ((!preserveEntityBinding || !hasExistingDescription) && existingParam.Description !== extractedParam.description) {
        existingParam.Description = extractedParam.description;
        hasChanges = true;
    }

    return hasChanges;
}

@RegisterClass(BaseEntity, 'MJ: Template Contents')
export class MJTemplateContentEntityServer extends MJTemplateContentEntity {
    private canWrite(operation: 'create' | 'update' | 'delete'): boolean {
        return CanWriteTemplateContent(
            this.ContextCurrentUser,
            this.ProviderToUse as IEntityDataProvider & DatabaseProviderBase,
            operation
        );
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (!this.canWrite(this.IsSaved ? 'update' : 'create')) {
            result.Errors.push(new ValidationErrorInfo('ID', WRITE_REFUSAL, this.ID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.canWrite('delete')) return RecordOwnerOnlyRefusal(this, 'delete', WRITE_REFUSAL);
        return super.Delete(options);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const operation = this.IsSaved ? 'update' : 'create';
        if (!this.canWrite(operation)) return RecordOwnerOnlyRefusal(this, operation, WRITE_REFUSAL);
        const provider = this.ProviderToUse as IEntityDataProvider & DatabaseProviderBase;

        // Start a database transaction
        await provider.BeginTransaction();

        try {
            // Check if this is a new record or if TemplateText has changed
            const templateTextField = this.GetFieldByName('TemplateText');
            const shouldExtractParams = !this.IsSaved || templateTextField.Dirty;

            // Save the template content first
            const saveResult = await super.Save(options);

            if (!saveResult) {
                await provider.RollbackTransaction();
                return false;
            }

            // Extract and sync parameters if needed
            if (shouldExtractParams && this.TemplateText && this.TemplateText.trim().length > 0) {
                await this.extractAndSyncParameters();
            }

            // Commit the transaction
            await provider.CommitTransaction();
            return true;
        } catch (e) {
            // Rollback on any error
            await provider.RollbackTransaction();
            LogError('Failed to save template content and extract parameters:', e);
            throw e;
        }
    }

    private async extractAndSyncParameters(): Promise<void> {
        // Nest the AI-driven extraction in its own transaction (a SAVEPOINT
        // on PG, a SAVE TRANSACTION on SS) so any failure inside this step
        // can't poison the parent `super.Save()`'s outer tx.
        //
        // SS and PG diverge on statement-error policy: SS rolls back only the
        // failing statement and keeps the tx alive, so the existing
        // try/catch + LogError already does the right thing there. PG aborts
        // the *entire* outer tx on any stmt error and refuses every
        // subsequent command except `ROLLBACK [TO SAVEPOINT]`. Failures here
        // are common — the AI prompt runner makes lookups that error when
        // no models have credentials, and the inner spCreateTemplateParam
        // call can hit signature-skew or transient DB issues — all of which
        // would otherwise bubble up to the parent `CommitTransaction` as
        // `current transaction is aborted, commands ignored until end of
        // transaction block` on PG, killing the entire `mj sync push`
        // batch even though the original `super.Save()` succeeded.
        //
        // The savepoint absorbs those errors and keeps PG's behavior
        // matching SS: the parent save commits, the parameter extraction
        // is best-effort. Nested begin/commit on SS has no abort to
        // recover from, so it's a transparent no-op.
        const provider = this.ProviderToUse as IEntityDataProvider & DatabaseProviderBase;
        await provider.BeginTransaction();
        try {
            // Run the hybrid extraction pipeline: deterministic parse + AI enrichment
            const result = await RunTemplateExtractionPipeline(
                this.TemplateText,
                this.Template,
                this.ContextCurrentUser,
            );

            if (result.warnings.length > 0) {
                console.warn('Template parameter extraction warnings:', result.warnings);
            }

            if (result.parameters.length > 0) {
                await this.syncTemplateParameters(result.parameters);
            }

            await provider.CommitTransaction();
        } catch (e) {
            // Best-effort rollback — RollbackTransaction itself can throw if
            // the underlying connection has already been torn down.
            try { await provider.RollbackTransaction(); } catch { /* swallow */ }
            LogError('Error extracting template parameters (rolled back to savepoint, parent save preserved):', e);
            // Don't re-throw — the parent save should still commit. The user
            // can still manually manage parameters if needed.
        }
    }

    private async syncTemplateParameters(extractedParams: MergedTemplateParameter[]): Promise<void> {
        // Use the entity's provider instead of creating new Metadata instance
        const md = this.ProviderToUse as IEntityDataProvider & DatabaseProviderBase;

        try {
            // Get existing template parameters
            const rv = this.RunViewProviderToUse;
            const existingParamsResult = await rv.RunView<MJTemplateParamEntity>({
                EntityName: 'MJ: Template Params',
                ExtraFilter: `TemplateID='${this.TemplateID}'`,
                ResultType: 'entity_object'
            }, this.ContextCurrentUser);

            if (!existingParamsResult.Success) {
                throw new Error(`Failed to load existing template parameters: ${existingParamsResult.ErrorMessage}`);
            }

            const existingParams = existingParamsResult.Results ?? [];

            // Determine if we're in single or multiple template content scenario
            const templateContentsResult = await rv.RunView({
                EntityName: 'MJ: Template Contents',
                ExtraFilter: `TemplateID='${this.TemplateID}'`,
                ResultType: 'simple'
            }, this.ContextCurrentUser);

            const isMultipleContents = templateContentsResult.Success &&
                                     templateContentsResult.Results &&
                                     templateContentsResult.Results.length > 1;

            // For single template content, all params have TemplateContentID = NULL
            // For multiple contents, we need to be more careful about global vs content-specific params
            const templateContentID = isMultipleContents ? this.ID : null;

            // Filter existing params relevant to this content
            const relevantExistingParams = existingParams.filter(p =>
                isMultipleContents ? UUIDsEqual(p.TemplateContentID, this.ID) : p.TemplateContentID == null
            );

            // Convert extracted param names to lowercase for comparison
            const extractedParamNames = extractedParams.map(p => p.name.toLowerCase());

            // Find parameters to add, update, or remove
            const paramsToAdd = extractedParams.filter(p =>
                !relevantExistingParams.some(ep => ep.Name.toLowerCase() === p.name.toLowerCase())
            );

            const paramsToUpdate = relevantExistingParams.filter(ep =>
                extractedParams.some(p => p.name.toLowerCase() === ep.Name.toLowerCase())
            );

            const paramsToRemove = relevantExistingParams.filter(ep =>
                !extractedParamNames.includes(ep.Name.toLowerCase())
            );

            // Prepare all save/delete operations
            const promises: Promise<boolean>[] = [];

            // Add new parameters
            for (const param of paramsToAdd) {
                const newParam = await md.GetEntityObject<MJTemplateParamEntity>('MJ: Template Params', this.ContextCurrentUser);
                newParam.TemplateID = this.TemplateID;
                newParam.TemplateContentID = templateContentID;
                newParam.Name = param.name;
                newParam.Type = param.type;
                newParam.IsRequired = param.isRequired;
                newParam.DefaultValue = param.defaultValue;
                newParam.Description = param.description;
                if (this.TransactionGroup) newParam.TransactionGroup = this.TransactionGroup;
                promises.push(newParam.Save());
            }

            // Update existing parameters if properties changed (preserving Entity/Record bindings)
            for (const existingParam of paramsToUpdate) {
                const extractedParam = extractedParams.find(p => p.name.toLowerCase() === existingParam.Name.toLowerCase());
                if (extractedParam && ApplyExtractedTemplateParamUpdates(existingParam, extractedParam)) {
                    if (this.TransactionGroup) existingParam.TransactionGroup = this.TransactionGroup;
                    promises.push(existingParam.Save());
                }
            }

            // Remove parameters that are no longer in the template
            for (const paramToRemove of paramsToRemove) {
                if (this.TransactionGroup) paramToRemove.TransactionGroup = this.TransactionGroup;
                promises.push(paramToRemove.Delete());
            }

            // Execute all operations in parallel
            if (promises.length > 0) {
                await Promise.all(promises); // saving these is non-critical
            }
        } catch (e) {
            LogError('Failed to sync template parameters:', e);
            throw e; // Re-throw since we're in a transaction
        }
    }
}
