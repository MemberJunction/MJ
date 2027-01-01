import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJProjectEntity,
    MJProjectRecordLinkEntity,
    ProjectHubEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';

function isMetadataProvider(candidate: unknown): candidate is IMetadataProvider {
    return Boolean(
        candidate &&
            typeof candidate === 'object' &&
            'Entities' in candidate &&
            'GetEntityObject' in candidate,
    );
}

/**
 * Server-side security guard for `MJ: Project Record Links`.
 *
 * Security invariants (zero privilege escalation):
 * 1. Always fails closed if `contextUser` or `provider` is unavailable (never skips authorization).
 * 2. Creating, updating, or deleting a Project Record Link requires `Edit` or `Owner`
 *    access on the parent `MJ: Projects` record (or Owner/System privilege).
 * 3. Creating or updating a link requires `CanRead` permission AND row-level read visibility
 *    on the target `(EntityID, RecordID)` with exact primary-key validation so a caller can
 *    never probe or attach records they are not authorized to read.
 * 4. For non-system callers, `AddedByUserID` is forced to `contextUser.ID` on create and
 *    cannot be tampered with on update.
 */
@RegisterClass(BaseEntity, 'MJ: Project Record Links')
export class MJProjectRecordLinkEntityServer extends MJProjectRecordLinkEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = this.resolveMetadataProvider();
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            if (!isSystem) {
                if (!contextUser || !provider) {
                    this.recordDenied(
                        this.IsSaved ? 'update' : 'create',
                        'Authenticated user context and metadata provider are required to save a Project Record Link.',
                    );
                    return false;
                }

                if (!this.IsSaved) {
                    this.AddedByUserID = contextUser.ID;
                } else {
                    const addedByField = this.GetFieldByName('AddedByUserID');
                    if (addedByField?.Dirty && !UUIDsEqual(String(addedByField.OldValue ?? ''), String(this.AddedByUserID ?? ''))) {
                        this.recordDenied('update', 'AddedByUserID cannot be modified after a link is created.');
                        return false;
                    }
                }

                if (!isOwnerType) {
                    const projectIds = this.collectProjectIdsToVerify();
                    if (projectIds.length === 0) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            'A valid ProjectID is required to link a record.',
                        );
                        return false;
                    }
                    for (const projectId of projectIds) {
                        const canEdit = await this.verifyProjectEditAccess(provider, projectId, contextUser);
                        if (!canEdit) {
                            this.recordDenied(
                                this.IsSaved ? 'update' : 'create',
                                'Linking or modifying records in a Project requires Edit or Owner permission on that Project.',
                            );
                            return false;
                        }
                    }

                    const canReadTarget = await this.verifyTargetRecordReadable(provider, contextUser);
                    if (!canReadTarget) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            'Cannot link a record you do not have permission to read.',
                        );
                        return false;
                    }
                }
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider = this.resolveMetadataProvider();
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            if (!isSystem) {
                if (!contextUser || !provider) {
                    this.recordDenied(
                        'delete',
                        'Authenticated user context and metadata provider are required to delete a Project Record Link.',
                    );
                    return false;
                }
                if (!isOwnerType) {
                    const projectIds = this.collectProjectIdsToVerify();
                    if (projectIds.length === 0) {
                        this.recordDenied('delete', 'Cannot delete a Project Record Link without a valid ProjectID.');
                        return false;
                    }
                    for (const projectId of projectIds) {
                        const canEdit = await this.verifyProjectEditAccess(provider, projectId, contextUser);
                        if (!canEdit) {
                            this.recordDenied(
                                'delete',
                                'Removing a linked record requires Edit or Owner permission on the Project.',
                            );
                            return false;
                        }
                    }
                }
            }
        }

        return super.Delete(options);
    }

    private resolveMetadataProvider(): IMetadataProvider | null {
        const candidate: unknown = this.ProviderToUse;
        return isMetadataProvider(candidate) ? candidate : null;
    }

    private collectProjectIdsToVerify(): string[] {
        const ids: string[] = [];
        const add = (val: unknown) => {
            if (typeof val === 'string' && val.trim().length > 0 && !ids.some((existing) => UUIDsEqual(existing, val))) {
                ids.push(val.trim());
            }
        };
        if (this.IsSaved && typeof this.GetFieldByName === 'function') {
            add(this.GetFieldByName('ProjectID')?.OldValue);
        }
        add(this.ProjectID);
        return ids;
    }

    private async verifyProjectEditAccess(
        provider: IMetadataProvider,
        projectId: string,
        contextUser: UserInfo,
    ): Promise<boolean> {
        const project = await provider.GetEntityObject<MJProjectEntity>('MJ: Projects', contextUser);
        const loaded = await project.Load(projectId);
        if (!loaded) {
            return false;
        }
        const level = await ProjectHubEngine.Instance.GetEffectiveProjectPermission(project, contextUser, provider);
        return level === 'Owner' || level === 'Edit';
    }

    private async verifyTargetRecordReadable(
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<boolean> {
        if (!this.EntityID || !this.RecordID?.trim()) {
            return false;
        }
        const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, this.EntityID));
        if (!entityInfo || !entityInfo.GetUserPermisions(contextUser).CanRead) {
            return false;
        }
        if (entityInfo.PrimaryKeys.length === 0) {
            return false;
        }

        let whereClause: string;
        try {
            const key = CompositeKey.FromURLSegment(entityInfo, this.RecordID.trim());
            if (!key.HasValue || key.KeyValuePairs.length !== entityInfo.PrimaryKeys.length) {
                return false;
            }
            const expectedPkNames = new Set(entityInfo.PrimaryKeys.map((pk) => pk.Name.toLowerCase()));
            const seenPkNames = new Set<string>();
            for (const kv of key.KeyValuePairs) {
                const lower = (kv.FieldName ?? '').trim().toLowerCase();
                if (!expectedPkNames.has(lower) || seenPkNames.has(lower)) {
                    return false;
                }
                if (kv.Value === null || kv.Value === undefined || String(kv.Value).trim().length === 0) {
                    return false;
                }
                seenPkNames.add(lower);
            }
            if (seenPkNames.size !== expectedPkNames.size) {
                return false;
            }
            whereClause =
                entityInfo.PrimaryKeys.length === 1
                    ? `${entityInfo.FirstPrimaryKey.Name}='${EscapeSQLString(String(key.KeyValuePairs[0]?.Value ?? ''))}'` // first-pk-ok: guarded by PrimaryKeys.length === 1
                    : key.ToWhereClause();
        } catch {
            return false;
        }

        const rv = RunView.FromMetadataProvider(provider);
        const check = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                Fields: entityInfo.PrimaryKeys.map((pk) => pk.Name),
                ExtraFilter: whereClause,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        return check.Success && check.Results.length > 0;
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = type;
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
