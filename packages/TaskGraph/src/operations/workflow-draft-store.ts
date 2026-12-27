import { createHash } from 'node:crypto';
import { DatabaseProviderBase, RunInEntityTransaction, WellKnownUserSource, type UserInfo, type BaseEntity } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    MJEnvironmentEntityExtended,
    type MJArtifactEntity,
    type MJArtifactTypeEntity,
    type MJArtifactVersionEntity,
    type MJRecordArtifactEntity,
    type MJAIAgentEntity,
} from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { ParseWorkflowDraftContent, type WorkflowOpenDraftOutput } from '@memberjunction/ai-core-plus';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { AcquireWorkflowTransactionLock } from '../workflow-enrollment-lock';
import { WorkflowReader } from './workflow-live-state';

interface ServerLink extends MJRecordArtifactEntity {
    RunWithWorkflowDraftRolePrivilege<T>(work: () => Promise<T>): Promise<T>;
}
export interface StoredWorkflowDraft extends WorkflowOpenDraftOutput {
    VersionNumber: number;
}
export function WorkflowContentHash(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
}
function requireID(id: string): void {
    if (!IsValidUUID(id)) throw new Error('Invalid workflow identifier.');
}
async function save(record: BaseEntity): Promise<void> {
    if (!(await record.Save())) throw new Error(record.LatestResult?.CompleteMessage || 'Workflow write failed.');
}

/** Publication and imported receipts require a real transaction and a database-owned lock. */
export class WorkflowDraftStore extends WorkflowReader {
    /** Ask the server entity to enforce inherited policy, including the per-user instance cap,
     * without saving an agent. Save re-evaluates that policy inside publication. */
    public async ValidateInstantiation(draft: WorkflowDraftDocument): Promise<void> {
        const agent = await this.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', this.User);
        agent.NewRecord();
        agent.Name = draft.Agent.Name;
        agent.TypeID = draft.Agent.TypeID;
        agent.BaseAgentID = draft.Agent.BaseAgentID;
        if (draft.Agent.CategoryID) agent.CategoryID = draft.Agent.CategoryID;
        agent.OwnerUserID = this.User.ID;
        agent.Status = 'Disabled';
        agent.InstantiationMode = 'None';
        const validation = await agent.ValidateAsync();
        if (!validation.Success) throw new Error(validation.Errors.map((e) => e.Message).join('\n'));
    }

    public async Atomic<T>(work: (db: DatabaseProviderBase) => Promise<T>): Promise<T> {
        const db = this.Provider;
        if (
            !(db instanceof DatabaseProviderBase) ||
            !db.SupportsEntityTransactions ||
            typeof db.BeginEntityTransaction !== 'function' ||
            !['sqlserver', 'postgresql'].includes(db.PlatformKey)
        ) {
            throw new Error('Workflow drafts require a transactional SQL provider with database locking.');
        }
        return RunInEntityTransaction(db, () => work(db));
    }

    public async Locked<T>(id: string, work: () => Promise<T>): Promise<T> {
        requireID(id);
        return this.Atomic(async (db) => {
            await AcquireWorkflowTransactionLock(db, 'mj_workflow_draft_' + id.trim().toLowerCase(), this.User);
            return work();
        });
    }

    /** Only for the server-maintained link and caller-authorized owned graph rows. */
    public async SystemWriter(): Promise<UserInfo> {
        const system = await WellKnownUserSource.Instance.GetSystemUser(this.Provider);
        if (!system) throw new Error('Workflow system write identity unavailable.');
        return system;
    }

    public async Link(key: 'ArtifactID' | 'RecordID', id: string): Promise<ServerLink | undefined> {
        requireID(id);
        const column = key === 'ArtifactID' ? 'ArtifactID' : 'LOWER(RecordID)';
        // fls-guard: the service inspects only IDs, role and pin. The caller must pass the
        // linked agent check before using the target. A hidden link must never mean "create".
        const internal = new WorkflowReader(this.Provider, await this.SystemWriter());
        const rows = await internal.Rows<ServerLink>({
            EntityName: 'MJ: Record Artifacts',
            ResultType: 'entity_object',
            ExtraFilter: "Role='Workflow Draft' AND EntityID=@entity AND " + column + '=@id',
            Parameters: { entity: this.Provider.EntityByName('MJ: AI Agents').ID, id: id.toLowerCase() },
        });
        if (rows.length > 1) throw new Error('Ambiguous workflow draft linkage.');
        return rows[0];
    }

    public async Pin(agentID: string, version: WorkflowOpenDraftOutput, existing?: ServerLink): Promise<void> {
        const link = existing ?? (await this.Provider.GetEntityObject<ServerLink>('MJ: Record Artifacts', await this.SystemWriter()));
        if (!existing) {
            link.NewRecord();
            link.EntityID = this.Provider.EntityByName('MJ: AI Agents').ID;
            link.RecordID = agentID.toLowerCase();
            link.ArtifactID = version.ArtifactID;
            link.Role = 'Workflow Draft';
            link.Sequence = 1;
        }
        if (!UUIDsEqual(link.RecordID, agentID) || !UUIDsEqual(link.ArtifactID, version.ArtifactID))
            throw new Error('Workflow link mismatch.');
        link.LinkedByUserID = this.User.ID;
        link.PinnedArtifactVersionID = version.ArtifactVersionID;
        await link.RunWithWorkflowDraftRolePrivilege(() => save(link));
    }

    private async typeID(): Promise<string> {
        const types = await this.Rows<Pick<MJArtifactTypeEntity, 'ID'>>({
            EntityName: 'MJ: Artifact Types',
            Fields: ['ID'],
            ResultType: 'simple',
            ExtraFilter: "Name='Workflow' AND IsEnabled=1",
        });
        if (types.length !== 1) throw new Error('Enabled Workflow artifact type required.');
        return types[0].ID;
    }

    public async Create(draft: WorkflowDraftDocument): Promise<StoredWorkflowDraft> {
        const artifact = await this.Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', this.User);
        artifact.NewRecord();
        artifact.Name = draft.Agent.Name;
        artifact.TypeID = await this.typeID();
        artifact.UserID = this.User.ID;
        artifact.Visibility = 'Always';
        artifact.EnvironmentID =
            (this.User as typeof this.User & { EnvironmentID?: string }).EnvironmentID ||
            MJEnvironmentEntityExtended.DefaultEnvironmentID;
        await save(artifact);
        return this.Append(artifact.ID, draft, 1);
    }

    public async Append(artifactID: string, draft: WorkflowDraftDocument, number: number): Promise<StoredWorkflowDraft> {
        const version = await this.Provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', this.User);
        version.NewRecord();
        version.ArtifactID = artifactID;
        version.UserID = this.User.ID;
        version.VersionNumber = number;
        version.Content = JSON.stringify(draft);
        version.ContentHash = WorkflowContentHash(version.Content);
        version.ContentSizeBytes = Buffer.byteLength(version.Content);
        version.ContentMode = 'Text';
        await save(version);
        return this.decode(version);
    }

    public async Read(artifactID: string, capability: 'Preview' | 'Edit' | 'Publish'): Promise<StoredWorkflowDraft> {
        requireID(artifactID);
        const access = await ArtifactPermissionEngine.Instance.ResolvePermissions(this.Provider, artifactID, this.User);
        if (!access.CanRead || (capability !== 'Preview' && !access.CanEdit)) throw new Error('Workflow artifact access denied.');
        const artifact = await this.Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', this.User);
        if (!(await artifact.Load(artifactID)) || !UUIDsEqual(artifact.TypeID, await this.typeID()))
            throw new Error('Workflow artifact required.');
        // MJ artifacts have Read/Edit/Delete/Share. Publishing requires owner or sharing authority plus agent edit.
        if (capability === 'Publish' && !UUIDsEqual(artifact.UserID, this.User.ID) && !access.CanShare) {
            throw new Error('Workflow publication requires ownership or sharing permission.');
        }
        return this.Version(artifactID);
    }

    public async Version(artifactID: string, pinned?: string): Promise<StoredWorkflowDraft> {
        requireID(artifactID);
        if (pinned !== undefined) requireID(pinned);
        const rows = await this.Rows<MJArtifactVersionEntity>({
            EntityName: 'MJ: Artifact Versions',
            ResultType: 'entity_object',
            OrderBy: 'VersionNumber DESC',
            MaxRows: 1,
            ExtraFilter: 'ArtifactID=@id' + (pinned ? ' AND ID=@pin' : ''),
            Parameters: pinned ? { id: artifactID, pin: pinned } : { id: artifactID },
        });
        if (!rows.length) throw new Error('Workflow version unavailable.');
        return this.decode(rows[0]);
    }

    private decode(version: MJArtifactVersionEntity): StoredWorkflowDraft {
        if (!version.Content) throw new Error('Missing workflow content.');
        const Draft = ParseWorkflowDraftContent(version.Content);
        if (!Draft) throw new Error('Invalid or unsupported workflow version.');
        return {
            ArtifactID: version.ArtifactID,
            ArtifactVersionID: version.ID,
            VersionNumber: version.VersionNumber,
            Draft,
            ContentHash: WorkflowContentHash(version.Content),
        };
    }
}
