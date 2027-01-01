import { BaseEntity, EntityDeleteOptions, EntitySaveOptions } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAISkillEntity } from '@memberjunction/core-entities';
import { DeleteWithPermissionRows } from './deleteWithPermissionRows';

/**
 * Server-side AISkill entity that defaults `CreatedByUserID` to the context user on
 * first save when the caller didn't set it explicitly.
 *
 * `CreatedByUserID` is NOT NULL with no DB default, and ownership drives access: a
 * skill with no permission rows is available only to its creator, Owner-type users and
 * the system user, and the creator manages the skill's grants. Interactive paths (the
 * skill form, `SkillImportExportService`) set it from their context user by
 * construction, but generic programmatic paths — the `Create Record` action used by
 * agents such as SkillSmith, Remote Operations, scripts — have no natural place to
 * inject it. Defaulting here keeps every server save path working and correctly
 * attributes ownership to the acting user.
 *
 * Deleting a skill also deletes its permission rows in the same transaction, so a skill
 * that carries grants can still be deleted by anyone allowed to delete it.
 */
@RegisterClass(BaseEntity, 'MJ: AI Skills')
export class MJAISkillEntityServer extends MJAISkillEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.IsSaved && !this.CreatedByUserID && this.ContextCurrentUser) {
            this.CreatedByUserID = this.ContextCurrentUser.ID;
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        return DeleteWithPermissionRows(
            this,
            this.ID,
            { PermissionEntityName: 'MJ: AI Skill Permissions', ParentIDColumn: 'SkillID', RecordLabel: 'AI skill' },
            () => super.Delete(options),
            () => this.captureRecordState(),
        );
    }

    /** Captures this record's in-memory state; the returned function puts it back after a rolled-back write. */
    private captureRecordState(): () => void {
        const snapshot = this.CaptureSaveRollbackSnapshot();
        return () => this.RestoreSaveRollbackSnapshot(snapshot);
    }
}
