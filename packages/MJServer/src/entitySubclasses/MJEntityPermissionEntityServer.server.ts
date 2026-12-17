import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, IMetadataProvider, LogError, TransactionGroupBase, ValidationResult } from '@memberjunction/core';
import { MJEntityPermissionEntity } from '@memberjunction/core-entities';
import { HttpPost } from '@memberjunction/network-utils';
import {
  ApplyOwnerOnlyValidation,
  CallerIsOwner,
  OwnerOnlyRecordLabel,
  OwnerOnlyRefusal,
  RecordOwnerOnlyRefusal,
  ReconcileFieldPermissionsQuietly,
  ReservePendingEntityPermission,
} from '@memberjunction/core-entities-server';
import { ___codeGenAPIPort, ___codeGenAPISubmissionDelay, ___codeGenAPIURL } from '../config.js';

/**
 * Server-side only class that extends the entity permissions object to watch for changes to entity permissions, build a queue of entities that have been changed, and then from time to time, submit
 * them to an API server that will execute the underlying permission changes at the database level.
 *
 * It is also the field-level-security lifecycle adapter for entity-permission changes. Snapshot
 * initialization creates field-permission rows for the roles holding entity access AT THE TIME
 * the flag is flipped; a role granted access afterwards has none, and on an enabled entity a
 * field with no rows is denied — so that role would pass the entity gate and then see zero
 * fields, which reads as a broken screen rather than a permissions gap. The reverse matters
 * too: a role that loses entity access leaves rows that can no longer affect any decision.
 *
 * Both responsibilities live here because `ClassFactory` resolves ONE class per entity name.
 * A second `@RegisterClass(BaseEntity, 'MJ: Entity Permissions')` in another package would not
 * compose with this one — priority auto-increments by load order, so whichever loaded last
 * would silently displace the other.
 *
 * This class is within the memberjunction/server package because it is closely coupled to other aspects of what
 * happens in the server. That's why it is not in the core-entities-server package.
 */
@RegisterClass(BaseEntity, 'MJ: Entity Permissions')
export class MJEntityPermissionEntityServer extends MJEntityPermissionEntity {
  protected static _entityIDQueue: string[] = [];
  protected static _lastModifiedTime: Date | null = null;
  protected static _submissionTimer: NodeJS.Timeout | null = null;
  protected static _submissionDelay: number = ___codeGenAPISubmissionDelay;
  protected static _baseURL: string = ___codeGenAPIURL;
  protected static _port: number = ___codeGenAPIPort;
  protected static _apiEndpoint: string = '/api/entity-permissions';

  // Method to construct the full URL dynamically
  protected static getSubmissionURL(): string {
    return `${this._baseURL}:${this._port}${this._apiEndpoint}`;
  }

  public static get EntityIDQueue(): string[] {
    return this._entityIDQueue;
  }

  public static ClearQueue(): void {
    this._entityIDQueue = [];
    this._submissionTimer = null;
  }
  public static AddToQueue(entityID: string): void {
    if (this._entityIDQueue.indexOf(entityID) === -1) this._entityIDQueue.push(entityID);
    this._lastModifiedTime = new Date();
    this.CheckStartSubmissionTimer();
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static CheckStartSubmissionTimer(): void {
    if (this._submissionTimer === null) {
      this.StartSubmissionTimer();
    } else {
      // we need to cancel the existing timer and start a new one
      clearTimeout(this._submissionTimer);
      this.StartSubmissionTimer();
    }
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static StartSubmissionTimer(): void {
    this._submissionTimer = setTimeout(() => {
      this.SubmitQueue();
    }, this._submissionDelay);
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected static async SubmitQueue(): Promise<void> {
    this._lastModifiedTime = null;

    // now, submit the queue to the API server
    // Check if there's anything to submit
    if (this._entityIDQueue.length > 0) {
      try {
        // The submission URL is our OWN CodeGen API (typically localhost) — deliberately NOT
        // routed through the SSRF guard, which would block an internal address by design.
        const response = await HttpPost<{ status?: string; errorMessage?: string }>(this.getSubmissionURL(), {
          entityIDArray: this._entityIDQueue,
        });

        // Check the HTTP status implicitly and API response explicitly
        if (response.Status === 200 && response.Data?.status === 'ok') {
          console.log('Queue submitted successfully.');
          // now, clear the queue and timer
          this.ClearQueue();
        } else {
          // Handle API indicating a failure
          console.error('Failed to submit queue:', response.Data?.errorMessage || 'Unknown error');
        }
      } catch (error) {
        // Handle errors here
        console.error('Failed to submit queue:', error);
        // Consider re-trying or logging the error based on your requirements
      }
    } else {
      console.log('No entities to submit.');
    }
  }

  private static readonly ownerOnlyLabel: OwnerOnlyRecordLabel = {
    WithArticle: 'an entity permission',
    Consequence: 'Entity permissions decide which records each role can read, create, update or delete.',
  };

  /** Only an Owner may create or change an entity permission — see core-entities-server's ownerOnlyWrites. */
  override Validate(): ValidationResult {
    return ApplyOwnerOnlyValidation(super.Validate(), this.ActiveUser, this.IsSaved, this.ID, MJEntityPermissionEntityServer.ownerOnlyLabel);
  }

  override async Save(options?: EntitySaveOptions): Promise<boolean> {
    // ReplayOnly skips Validate(), where the Owner-only rule lives — refuse it for non-Owners.
    if (options?.ReplayOnly && !CallerIsOwner(this.ActiveUser)) {
      return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', OwnerOnlyRefusal(MJEntityPermissionEntityServer.ownerOnlyLabel, 'replay'));
    }
    this.clearFiltersOfUngrantedVerbs();

    // simply queue up the entity ID
    if (this.Dirty || options?.IgnoreDirtyState) MJEntityPermissionEntityServer.AddToQueue(this.EntityID);

    // Capture before the save — afterwards nothing is dirty and the dirty check reads false.
    const affectsFieldSecurity = this.affectsFieldPermissionRows();

    // In a transaction group, field rules for this role enrolled after this row may rely on it.
    const group = this.TransactionGroup;
    const releasePending = group ? ReservePendingEntityPermission(group, this.EntityID, this.RoleID) : null;
    if (!(await super.Save(options))) {
      releasePending?.();
      return false;
    }

    if (affectsFieldSecurity) {
      if (group) {
        this.reconcileAfterGroupCommits(group, this.EntityID);
      } else {
        await this.reconcileFieldPermissions(this.EntityID);
      }
    }
    return true;
  }

  /**
   * In a transaction group the write above only enrolled the row, so a reconcile now would read the
   * database before the row exists and do nothing — a role given its first entity permission would
   * keep no field rules but the ones in the same group. Runs it once the group has committed.
   */
  private reconcileAfterGroupCommits(group: TransactionGroupBase, entityID: string): void {
    const subscription = group.TransactionNotifications$.subscribe(({ success }) => {
      subscription.unsubscribe();
      if (success) {
        void this.refreshThenReconcile(entityID);
      }
    });
  }

  /**
   * The reconcile takes its desired state from the entity's loaded permissions, which do not yet
   * include rows the group just wrote, so the metadata is refreshed first. Failures are logged,
   * like the reconcile itself: the group has already committed.
   */
  private async refreshThenReconcile(entityID: string): Promise<void> {
    try {
      const provider = this.ProviderToUse as unknown as IMetadataProvider;
      await provider?.Refresh();
      await this.reconcileFieldPermissions(entityID);
    } catch (e) {
      LogError('[FieldSecurity] Reconcile after a transaction group failed', undefined, e);
    }
  }

  override async Delete(options: EntityDeleteOptions): Promise<boolean> {
    if (!CallerIsOwner(this.ActiveUser)) {
      return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJEntityPermissionEntityServer.ownerOnlyLabel, 'delete'));
    }
    // Capture before the delete — afterwards this record's EntityID is gone.
    const targetEntityID = this.EntityID;

    const success = await super.Delete(options);

    // simply queue up the entity ID if the delete worked
    if (success) {
      MJEntityPermissionEntityServer.AddToQueue(targetEntityID);
      const group = this.TransactionGroup;
      if (group) {
        this.reconcileAfterGroupCommits(group, targetEntityID);
      } else {
        await this.reconcileFieldPermissions(targetEntityID);
      }
    }

    return success;
  }

  /**
   * Clears the row-level security filter of every verb this row does not grant, so a row never
   * keeps a filter beside a cleared `Can<Op>` flag. Readers ignore such a filter (they only collect
   * filters from rows whose flag is set), but code that reads permissions more widely would still
   * see it, and an administrator reading the row cannot tell whether it applies.
   */
  protected clearFiltersOfUngrantedVerbs(): void {
    if (!this.CanRead && this.ReadRLSFilterID) this.ReadRLSFilterID = null;
    if (!this.CanCreate && this.CreateRLSFilterID) this.CreateRLSFilterID = null;
    if (!this.CanUpdate && this.UpdateRLSFilterID) this.UpdateRLSFilterID = null;
    if (!this.CanDelete && this.DeleteRLSFilterID) this.DeleteRLSFilterID = null;
  }

  /**
   * Whether this save can change which field-permission rows should exist.
   *
   * Only the access flags and the role matter — the field-permission delta keys off a role's
   * effective entity-level access, so an edit to an RLS filter changes nothing here. A new
   * record always counts, since it may be the grant that brings a role into scope.
   */
  protected affectsFieldPermissionRows(): boolean {
    if (!this.IsSaved) return true;

    return ['Type', 'CanRead', 'CanUpdate', 'CanCreate', 'RoleID'].some(
      (fieldName) => this.GetFieldByName(fieldName)?.Dirty === true
    );
  }

  /**
   * Reconciles the target entity's field-permission rows, when that entity has field security
   * switched on. The flag check keeps this free for the overwhelming majority of permission
   * edits, which are on entities that never opted in.
   *
   * Runs AFTER the permission write commits, and failures are logged rather than thrown: the
   * save that triggered it has already succeeded, so reporting it as failed would be wrong.
   * Missing rows fail closed until the next reconciliation.
   */
  protected async reconcileFieldPermissions(entityID: string): Promise<void> {
    if (!entityID) return;

    const provider = this.ProviderToUse as unknown as IMetadataProvider;
    const entityInfo = provider?.Entities?.find((e) => UUIDsEqual(e.ID, entityID));
    if (!entityInfo?.EnableFieldLevelSecurity) return;

    await ReconcileFieldPermissionsQuietly(entityInfo, provider, this.ContextCurrentUser);
  }
}