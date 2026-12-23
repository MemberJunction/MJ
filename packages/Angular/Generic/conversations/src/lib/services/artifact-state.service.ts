import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, combineLatest } from 'rxjs';
import { map, shareReplay } from 'rxjs/operators';
import { MJArtifactEntity, MJArtifactVersionEntity, MJCollectionArtifactEntity } from '@memberjunction/core-entities';
import { Metadata, RunView, UserInfo, IMetadataProvider } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ArtifactPermissionService } from './artifact-permission.service';

/**
 * State management for artifacts and the artifact panel
 * Handles artifact CRUD operations and caching with permission enforcement
 */
@Injectable({
  providedIn: 'root'
})
export class ArtifactStateService {
  private _activeArtifactId$ = new BehaviorSubject<string | null>(null);
  private _activeVersionNumber$ = new BehaviorSubject<number | null>(null);
  private _artifacts$ = new BehaviorSubject<Map<string, MJArtifactEntity>>(new Map());
  private _isPanelOpen$ = new BehaviorSubject<boolean>(false);
  private _panelMode$ = new BehaviorSubject<'view' | 'edit'>('view');
  private openRequestSeq = 0;
  private cacheEpoch = 0;
  private deletedArtifactIds = new Set<string>();

  // Public observable streams
  public readonly ActiveArtifactId$ = this._activeArtifactId$.asObservable();

  /** @deprecated Use {@link ActiveArtifactId$}. */
  public get activeArtifactId$() {
    return this.ActiveArtifactId$;
  }
  public readonly ActiveVersionNumber$ = this._activeVersionNumber$.asObservable();

  /** @deprecated Use {@link ActiveVersionNumber$}. */
  public get activeVersionNumber$() {
    return this.ActiveVersionNumber$;
  }
  public readonly IsPanelOpen$ = this._isPanelOpen$.asObservable();

  /** @deprecated Use {@link IsPanelOpen$}. */
  public get isPanelOpen$() {
    return this.IsPanelOpen$;
  }
  public readonly PanelMode$ = this._panelMode$.asObservable();

  /** @deprecated Use {@link PanelMode$}. */
  public get panelMode$() {
    return this.PanelMode$;
  }

  // Derived observable for active artifact
  public readonly ActiveArtifact$: Observable<MJArtifactEntity | null> = combineLatest([
    this.ActiveArtifactId$,
    this._artifacts$
  ]).pipe(
    map(([id, artifacts]) => id ? artifacts.get(id) || null : null),
    shareReplay(1)
  );

  /** @deprecated Use {@link ActiveArtifact$}. */
  public get activeArtifact$(): Observable<MJArtifactEntity | null> {
    return this.ActiveArtifact$;
  }

  private _provider: IMetadataProvider | null = null;

  constructor(private artifactPermissionService: ArtifactPermissionService) {}

  /**
   * The metadata provider this service uses. When unset, falls back to Metadata.Provider.
   * Setting it propagates to the dependent artifact-permission service.
   */
  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value;
    if (value !== null) {
      this.artifactPermissionService.Provider = value;
    }
  }

  /**
   * Check if current user can read an artifact
   * @param artifactId The artifact ID
   * @param currentUser The current user context
   * @returns True if user has read permission
   */
  async CanReadArtifact(artifactId: string, currentUser: UserInfo): Promise<boolean> {
    return this.artifactPermissionService.checkPermission(artifactId, currentUser.ID, 'read', currentUser);
  }

  /** @deprecated Use {@link CanReadArtifact}. */
  async canReadArtifact(artifactId: string, currentUser: UserInfo): Promise<boolean> {
    return this.CanReadArtifact(artifactId, currentUser);
  }

  /**
   * Check if current user can edit an artifact
   * @param artifactId The artifact ID
   * @param currentUser The current user context
   * @returns True if user has edit permission
   */
  async CanEditArtifact(artifactId: string, currentUser: UserInfo): Promise<boolean> {
    return this.artifactPermissionService.checkPermission(artifactId, currentUser.ID, 'edit', currentUser);
  }

  /** @deprecated Use {@link CanEditArtifact}. */
  async canEditArtifact(artifactId: string, currentUser: UserInfo): Promise<boolean> {
    return this.CanEditArtifact(artifactId, currentUser);
  }

  /**
   * Check if current user can share an artifact
   * @param artifactId The artifact ID
   * @param currentUser The current user context
   * @returns True if user has share permission
   */
  async CanShareArtifact(artifactId: string, currentUser: UserInfo): Promise<boolean> {
    return this.artifactPermissionService.checkPermission(artifactId, currentUser.ID, 'share', currentUser);
  }

  /** @deprecated Use {@link CanShareArtifact}. */
  async canShareArtifact(artifactId: string, currentUser: UserInfo): Promise<boolean> {
    return this.CanShareArtifact(artifactId, currentUser);
  }

  /**
   * Opens an artifact in the panel
   * @param id The artifact ID
   * @param versionNumber Optional specific version number
   */
  OpenArtifact(id: string, versionNumber?: number): void {
    this.openRequestSeq++;
    this.applyOpenArtifact(id, versionNumber);
  }

  private applyOpenArtifact(id: string, versionNumber?: number): void {
    this._activeArtifactId$.next(id);
    this._activeVersionNumber$.next(versionNumber || null);
    this._isPanelOpen$.next(true);
  }

  /** @deprecated Use {@link OpenArtifact}. */
  openArtifact(id: string, versionNumber?: number): void {
    return this.OpenArtifact(id, versionNumber);
  }

  /**
   * Opens an artifact by version ID
   * @param versionId The artifact version ID
   */
  async OpenArtifactByVersionId(versionId: string): Promise<void> {
    const requestSeq = ++this.openRequestSeq;
    try {
      const md = this.Provider;
      const version = await md.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions');
      const loaded = await version.Load(versionId);

      if (requestSeq !== this.openRequestSeq) {
        return;
      }

      if (loaded) {
        if (this.deletedArtifactIds.has(NormalizeUUID(version.ArtifactID))) {
          return;
        }
        // Open the artifact with the specific version number
        this.applyOpenArtifact(version.ArtifactID, version.VersionNumber);
      } else {
        console.error('Failed to load artifact version:', versionId);
      }
    } catch (error) {
      console.error('Error loading artifact version:', error);
    }
  }

  /** @deprecated Use {@link OpenArtifactByVersionId}. */
  async openArtifactByVersionId(versionId: string): Promise<void> {
    return this.OpenArtifactByVersionId(versionId);
  }

  /**
   * Closes the artifact panel
   */
  CloseArtifact(): void {
    this.openRequestSeq++;
    this._activeArtifactId$.next(null);
    this._activeVersionNumber$.next(null);
    this._isPanelOpen$.next(false);
    this._panelMode$.next('view');
  }

  /** @deprecated Use {@link CloseArtifact}. */
  closeArtifact(): void {
    return this.CloseArtifact();
  }

  /**
   * Toggles the panel open/closed state
   */
  TogglePanel(): void {
    this._isPanelOpen$.next(!this._isPanelOpen$.value);
  }

  /** @deprecated Use {@link TogglePanel}. */
  togglePanel(): void {
    return this.TogglePanel();
  }

  /**
   * Sets the panel mode
   * @param mode The mode ('view' or 'edit')
   */
  SetPanelMode(mode: 'view' | 'edit'): void {
    this._panelMode$.next(mode);
  }

  /** @deprecated Use {@link SetPanelMode}. */
  setPanelMode(mode: 'view' | 'edit'): void {
    return this.SetPanelMode(mode);
  }

  /**
   * Caches an artifact in memory
   * @param artifact The artifact to cache
   */
  CacheArtifact(artifact: MJArtifactEntity): void {
    const current = this._artifacts$.value;
    current.set(artifact.ID, artifact);
    this._artifacts$.next(new Map(current));
  }

  /** @deprecated Use {@link CacheArtifact}. */
  cacheArtifact(artifact: MJArtifactEntity): void {
    return this.CacheArtifact(artifact);
  }

  /**
   * Removes an artifact from cache
   * @param id The artifact ID
   */
  RemoveCachedArtifact(id: string): void {
    const current = this._artifacts$.value;
    current.delete(id);
    this._artifacts$.next(new Map(current));
  }

  /** @deprecated Use {@link RemoveCachedArtifact}. */
  removeCachedArtifact(id: string): void {
    return this.RemoveCachedArtifact(id);
  }

  /**
   * Clears all cached artifacts
   */
  ClearCache(): void {
    this.cacheEpoch++;
    this._artifacts$.next(new Map());
  }

  /** @deprecated Use {@link ClearCache}. */
  clearCache(): void {
    return this.ClearCache();
  }

  /**
   * Loads artifacts for a collection
   * @param collectionId The collection ID
   * @param currentUser The current user context
   * @returns Array of artifacts
   */
  async LoadArtifactsForCollection(collectionId: string, currentUser: UserInfo): Promise<MJArtifactEntity[]> {
    const epoch = this.cacheEpoch;
    try {
      const rv = RunView.FromMetadataProvider(this.Provider);
      // Resolve version IDs from collection links, then artifact IDs from versions (no protected subqueries)
      const colLinksRes = await rv.RunView<{ ArtifactVersionID?: string | null }>(
        {
          EntityName: 'MJ: Collection Artifacts',
          ExtraFilter: `CollectionID='${collectionId}'`,
          Fields: ['ArtifactVersionID'],
          ResultType: 'simple'
        },
        currentUser
      );
      const versionIds = Array.from(
        new Set(
          (colLinksRes.Success && colLinksRes.Results ? colLinksRes.Results : [])
            .map((r) => (r.ArtifactVersionID ?? '').trim())
            .filter((id) => id.length > 0)
        )
      );
      if (versionIds.length === 0) {
        return [];
      }

      const quotedVersionIds = versionIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');
      const versionsRes = await rv.RunView<{ ArtifactID?: string | null }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ID IN (${quotedVersionIds})`,
          Fields: ['ArtifactID'],
          ResultType: 'simple'
        },
        currentUser
      );
      const artifactIds = Array.from(
        new Set(
          (versionsRes.Success && versionsRes.Results ? versionsRes.Results : [])
            .map((r) => (r.ArtifactID ?? '').trim())
            .filter((id) => id.length > 0)
        )
      );
      if (artifactIds.length === 0) {
        return [];
      }

      const quotedArtifactIds = artifactIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');
      const artifactsResult = await rv.RunView<MJArtifactEntity>(
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `ID IN (${quotedArtifactIds})`,
          OrderBy: '__mj_CreatedAt DESC',
          ResultType: 'entity_object'
        },
        currentUser
      );

      if (artifactsResult.Success && artifactsResult.Results) {
        if (epoch === this.cacheEpoch) {
          artifactsResult.Results.forEach(artifact => {
            if (!this.deletedArtifactIds.has(NormalizeUUID(artifact.ID))) {
              this.CacheArtifact(artifact);
            }
          });
        }
        return artifactsResult.Results.filter(a => !this.deletedArtifactIds.has(NormalizeUUID(a.ID)));
      }
      return [];
    } catch (error) {
      console.error('Error loading collection artifacts:', error);
      return [];
    }
  }

  /** @deprecated Use {@link LoadArtifactsForCollection}. */
  async loadArtifactsForCollection(collectionId: string, currentUser: UserInfo): Promise<MJArtifactEntity[]> {
    return this.LoadArtifactsForCollection(collectionId, currentUser);
  }

  /**
   * Loads artifact VERSIONS for a collection (all versions, not deduplicated by artifact ID)
   * This method returns each version as a separate item with its parent artifact metadata
   * @param collectionId The collection ID
   * @param currentUser The current user context
   * @returns Array of objects containing version and parent artifact info
   */
  async LoadArtifactVersionsForCollection(
    collectionId: string,
    currentUser: UserInfo,
    bypassCache: boolean = false
  ): Promise<Array<{ version: MJArtifactVersionEntity; artifact: MJArtifactEntity }>> {
    const epoch = this.cacheEpoch;
    try {
      const rv = RunView.FromMetadataProvider(this.Provider);

      // Resolve membership from the join entity directly rather than via a subquery
      // embedded in an Artifact Versions filter. The server RunView cache is invalidated
      // per-entity: removing a Collection Artifacts link does NOT invalidate a cached
      // 'MJ: Artifact Versions' query whose subquery happens to reference the link table,
      // so the removed artifact would keep appearing. Querying the join entity directly
      // means this read is invalidated whenever a link is added or removed.
      //
      // `bypassCache` is passed right after a move: the link delete's cache invalidation
      // is asynchronous relative to Delete() resolving, so an immediate cached read can
      // still return the old membership. Bypassing reads the committed DB state directly.
      const linkResult = await rv.RunView<{ ArtifactVersionID: string }>({
        EntityName: 'MJ: Collection Artifacts',
        ExtraFilter: `CollectionID='${collectionId}'`,
        Fields: ['ArtifactVersionID'],
        ResultType: 'simple',
        BypassCache: bypassCache
      }, currentUser);

      if (!linkResult.Success) {
        return [];
      }

      const versionIds = [...new Set(
        (linkResult.Results ?? [])
          .map(r => r.ArtifactVersionID)
          .filter((id): id is string => !!id)
      )];

      if (versionIds.length === 0) {
        return [];
      }

      // Load the specific versions that are members of this collection.
      const versionResult = await rv.RunView<MJArtifactVersionEntity>({
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ID IN (${versionIds.map(id => `'${id}'`).join(',')})`,
        OrderBy: '__mj_UpdatedAt DESC',
        ResultType: 'entity_object'
      }, currentUser);

      if (!versionResult.Success || !versionResult.Results) {
        return [];
      }

      // Load parent artifacts for display metadata
      const artifactIds = [...new Set(versionResult.Results.map(v => v.ArtifactID))];
      const artifactMap = new Map<string, MJArtifactEntity>();

      if (artifactIds.length > 0) {
        const artifactFilter = artifactIds.map(id => `ID='${id}'`).join(' OR ');
        const artifactResult = await rv.RunView<MJArtifactEntity>({
          EntityName: 'MJ: Artifacts',
          ExtraFilter: artifactFilter,
          ResultType: 'entity_object'
        }, currentUser);

        if (artifactResult.Success && artifactResult.Results) {
          artifactResult.Results.forEach(a => {
            if (!this.deletedArtifactIds.has(NormalizeUUID(a.ID))) {
              artifactMap.set(a.ID, a);
              if (epoch === this.cacheEpoch) {
                this.CacheArtifact(a); // Cache parent artifacts
              }
            }
          });
        }
      }

      // Combine version + artifact
      return versionResult.Results
        .map(version => ({
          version,
          artifact: artifactMap.get(version.ArtifactID)!
        }))
        .filter(item => item.artifact != null);
    } catch (error) {
      console.error('Error loading collection artifact versions:', error);
      return [];
    }
  }

  /** @deprecated Use {@link LoadArtifactVersionsForCollection}. */
  async loadArtifactVersionsForCollection(
    collectionId: string,
    currentUser: UserInfo,
    bypassCache: boolean = false
  ): Promise<Array<{ version: MJArtifactVersionEntity; artifact: MJArtifactEntity }>> {
    return this.LoadArtifactVersionsForCollection(collectionId, currentUser, bypassCache);
  }

  /**
   * Loads a single artifact by ID
   * @param id The artifact ID
   * @param currentUser The current user context
   * @returns The artifact entity or null
   */
  async LoadArtifact(id: string, currentUser: UserInfo): Promise<MJArtifactEntity | null> {
    const epoch = this.cacheEpoch;
    try {
      const md = this.Provider;
      const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', currentUser);
      const loaded = await artifact.Load(id);

      if (loaded) {
        if (this.deletedArtifactIds.has(NormalizeUUID(artifact.ID))) {
          return null;
        }
        if (epoch === this.cacheEpoch) {
          this.CacheArtifact(artifact);
        }
        return artifact;
      }
      return null;
    } catch (error) {
      console.error('Error loading artifact:', error);
      return null;
    }
  }

  /** @deprecated Use {@link LoadArtifact}. */
  async loadArtifact(id: string, currentUser: UserInfo): Promise<MJArtifactEntity | null> {
    return this.LoadArtifact(id, currentUser);
  }

  /**
   * Creates a new artifact
   * @param data Artifact data
   * @param currentUser The current user context
   * @returns The created artifact
   */
  async CreateArtifact(data: Partial<MJArtifactEntity>, currentUser: UserInfo): Promise<MJArtifactEntity> {
    const md = this.Provider;
    const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', currentUser);

    Object.assign(artifact, data);

    const saved = await artifact.Save();
    if (saved) {
      this.deletedArtifactIds.delete(NormalizeUUID(artifact.ID));
      this.CacheArtifact(artifact);
      return artifact;
    } else {
      throw new Error(artifact.LatestResult?.Message || 'Failed to create artifact');
    }
  }

  /** @deprecated Use {@link CreateArtifact}. */
  async createArtifact(data: Partial<MJArtifactEntity>, currentUser: UserInfo): Promise<MJArtifactEntity> {
    return this.CreateArtifact(data, currentUser);
  }

  /**
   * Updates an artifact
   * @param id The artifact ID
   * @param updates The fields to update
   * @param currentUser The current user context
   * @returns True if successful
   */
  async UpdateArtifact(id: string, updates: Partial<MJArtifactEntity>, currentUser: UserInfo): Promise<boolean> {
    // Check edit permission
    const canEdit = await this.artifactPermissionService.checkPermission(id, currentUser.ID, 'edit', currentUser);
    if (!canEdit) {
      throw new Error('You do not have permission to edit this artifact');
    }

    const md = this.Provider;
    const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', currentUser);

    const loaded = await artifact.Load(id);
    if (!loaded) {
      throw new Error('Artifact not found');
    }

    Object.assign(artifact, updates);

    const saved = await artifact.Save();
    if (saved) {
      this.CacheArtifact(artifact);
      return true;
    } else {
      throw new Error(artifact.LatestResult?.Message || 'Failed to update artifact');
    }
  }

  /** @deprecated Use {@link UpdateArtifact}. */
  async updateArtifact(id: string, updates: Partial<MJArtifactEntity>, currentUser: UserInfo): Promise<boolean> {
    return this.UpdateArtifact(id, updates, currentUser);
  }

  /**
   * Deletes an artifact
   * @param id The artifact ID
   * @param currentUser The current user context
   * @returns True if successful
   */
  async DeleteArtifact(id: string, currentUser: UserInfo): Promise<boolean> {
    // Check edit permission (required for deletion)
    const canEdit = await this.artifactPermissionService.checkPermission(id, currentUser.ID, 'edit', currentUser);
    if (!canEdit) {
      throw new Error('You do not have permission to delete this artifact');
    }

    const md = this.Provider;
    const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', currentUser);

    const loaded = await artifact.Load(id);
    if (!loaded) {
      throw new Error('Artifact not found');
    }

    const deleted = await artifact.Delete();
    if (deleted) {
      this.cacheEpoch++;
      this.openRequestSeq++;
      this.deletedArtifactIds.add(NormalizeUUID(id));
      this.RemoveCachedArtifact(id);
      if (UUIDsEqual(this._activeArtifactId$.value, id)) {
        this.CloseArtifact();
      }
      return true;
    } else {
      throw new Error(artifact.LatestResult?.Message || 'Failed to delete artifact');
    }
  }

  /** @deprecated Use {@link DeleteArtifact}. */
  async deleteArtifact(id: string, currentUser: UserInfo): Promise<boolean> {
    return this.DeleteArtifact(id, currentUser);
  }

  /**
   * Adds an artifact version to a collection
   * @param artifactId The artifact ID (for permission checking)
   * @param collectionId The collection ID
   * @param currentUser The current user context
   * @param versionId Optional specific version ID. If not provided, uses latest version
   */
  async AddToCollection(artifactId: string, collectionId: string, currentUser: UserInfo, versionId?: string): Promise<void> {
    // Check edit permission (required to modify collection membership)
    const canEdit = await this.artifactPermissionService.checkPermission(artifactId, currentUser.ID, 'edit', currentUser);
    if (!canEdit) {
      throw new Error('You do not have permission to add this artifact to a collection');
    }

    // Get version ID if not provided
    let targetVersionId = versionId;
    if (!targetVersionId) {
      const rv = RunView.FromMetadataProvider(this.Provider);
      // conversation-scope: artifact-wide read, no conversation path applies
      const versionResult = await rv.RunView<any>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${artifactId}'`,
          OrderBy: 'VersionNumber DESC',
          MaxRows: 1,
          SkipTotalRowCount: true,
          ResultType: 'entity_object'
        },
        currentUser
      );

      if (!versionResult.Success || !versionResult.Results || versionResult.Results.length === 0) {
        throw new Error('No versions found for artifact');
      }

      targetVersionId = versionResult.Results[0].ID;
    }

    const md = this.Provider;
    const collectionArtifact = await md.GetEntityObject('MJ: Collection Artifacts', currentUser);

    (collectionArtifact as any).CollectionID = collectionId;
    (collectionArtifact as any).ArtifactVersionID = targetVersionId;

    const saved = await collectionArtifact.Save();
    if (!saved) {
      throw new Error('Failed to add artifact to collection');
    }
  }

  /** @deprecated Use {@link AddToCollection}. */
  async addToCollection(artifactId: string, collectionId: string, currentUser: UserInfo, versionId?: string): Promise<void> {
    return this.AddToCollection(artifactId, collectionId, currentUser, versionId);
  }

  /**
   * Removes all versions of an artifact from a collection
   * @param artifactId The artifact ID
   * @param collectionId The collection ID
   * @param currentUser The current user context
   */
  async RemoveFromCollection(artifactId: string, collectionId: string, currentUser: UserInfo): Promise<void> {
    // Check edit permission (required to modify collection membership)
    const canEdit = await this.artifactPermissionService.checkPermission(artifactId, currentUser.ID, 'edit', currentUser);
    if (!canEdit) {
      throw new Error('You do not have permission to remove this artifact from a collection');
    }

    const rv = RunView.FromMetadataProvider(this.Provider);
    // Resolve version IDs for this artifact first (no protected subquery)
    const versionsRes = await rv.RunView<{ ID?: string | null }>(
      {
        EntityName: 'MJ: Artifact Versions',
        ExtraFilter: `ArtifactID='${artifactId}'`,
        Fields: ['ID'],
        ResultType: 'simple'
      },
      currentUser
    );
    const versionIds = Array.from(
      new Set(
        (versionsRes.Success && versionsRes.Results ? versionsRes.Results : [])
          .map((r) => (r.ID ?? '').trim())
          .filter((id) => id.length > 0)
      )
    );
    if (versionIds.length === 0) {
      throw new Error('Collection artifact link not found');
    }

    const quotedVersionIds = versionIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');
    const result = await rv.RunView<MJCollectionArtifactEntity>(
      {
        EntityName: 'MJ: Collection Artifacts',
        ExtraFilter: `CollectionID='${collectionId}' AND ArtifactVersionID IN (${quotedVersionIds})`,
        ResultType: 'entity_object'
      },
      currentUser
    );

    if (!result.Success) {
      throw new Error(result.ErrorMessage || 'Failed to find collection artifact');
    }

    if (!result.Results || result.Results.length === 0) {
      throw new Error('Collection artifact link not found');
    }

    // Delete all version associations
    for (const collectionArtifact of result.Results) {
      const deleted = await collectionArtifact.Delete();
      if (!deleted) {
        const errorMsg = collectionArtifact.LatestResult?.Message || 'Failed to remove artifact from collection';
        throw new Error(errorMsg);
      }
    }
  }

  /** @deprecated Use {@link RemoveFromCollection}. */
  async removeFromCollection(artifactId: string, collectionId: string, currentUser: UserInfo): Promise<void> {
    return this.RemoveFromCollection(artifactId, collectionId, currentUser);
  }
}