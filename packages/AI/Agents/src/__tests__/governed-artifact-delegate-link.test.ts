import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import * as coreEntities from '@memberjunction/core-entities';
import {
  ArtifactMetadataEngine,
  ArtifactPermissionEngine,
  BaseArtifactPermissionDelegate,
  type ArtifactDelegateContext,
  type DelegatePermissionDecision,
  type MJArtifactEntity,
  type MJArtifactTypeEntity,
  type MJArtifactVersionEntity,
} from '@memberjunction/core-entities';
import { GovernedArtifactService } from '../GovernedArtifactService';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const HOST_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const HOST_RECORD_ID = '33333333-3333-4333-8333-333333333333';
const ARTIFACT_TYPE_ID = '44444444-4444-4444-8444-444444444444';
const ARTIFACT_ID = '55555555-5555-4555-8555-555555555555';
const VERSION_ID = '66666666-6666-4666-8666-666666666666';
const RECORD_ARTIFACT_ID = '77777777-7777-4777-8777-777777777777';

function makeUser(): UserInfo {
  return new UserInfo(undefined, { ID: USER_ID, Name: 'Test User', Email: 'user@example.com', UserRoles: [] });
}

function makeFakeEntities() {
  const artifact = {
    ID: ARTIFACT_ID,
    Name: '',
    Description: '',
    TypeID: '',
    EnvironmentID: '',
    UserID: '',
    DelegateEntityID: null as string | null,
    DelegateRecordID: null as string | null,
    LatestResult: { CompleteMessage: '' },
    NewRecord: vi.fn(),
    Save: vi.fn(async () => true),
    Delete: vi.fn(async () => true),
  };
  const version = {
    ID: VERSION_ID,
    ArtifactID: '',
    VersionNumber: 1,
    UserID: '',
    ContentMode: '',
    MimeType: '',
    Content: '',
    ContentHash: '',
    ContentSizeBytes: 0,
    Comments: '',
    Configuration: null as string | null,
    LatestResult: { CompleteMessage: '' },
    NewRecord: vi.fn(),
    Save: vi.fn(async () => true),
    Delete: vi.fn(async () => true),
  };
  const recordArtifact = {
    ID: RECORD_ARTIFACT_ID,
    EntityID: '',
    RecordID: '',
    ArtifactID: '',
    Role: '',
    Sequence: 0,
    ContextDescription: null as string | null,
    LinkedByUserID: '',
    PinnedArtifactVersionID: null as string | null,
    LatestResult: { CompleteMessage: '' },
    NewRecord: vi.fn(),
    Save: vi.fn(async () => true),
    Delete: vi.fn(async () => true),
  };

  const collectionArtifact = {
    ID: '88888888-8888-4888-8888-888888888888',
    CollectionID: '',
    ArtifactVersionID: '',
    Sequence: 0,
    LatestResult: { CompleteMessage: '' },
    NewRecord: vi.fn(),
    Save: vi.fn(async () => true),
    Delete: vi.fn(async () => true),
  };

  let recordArtifactsCanCreate = true;
  const provider = {
    EntityByName: vi.fn((name: string) => {
      if (name === 'Projects') return { ID: HOST_ENTITY_ID, Name: 'Projects' };
      if (name === 'MJ: Record Artifacts') {
        return {
          ID: '99999999-1111-4111-8111-111111111111',
          Name: 'MJ: Record Artifacts',
          GetUserPermisions: () => ({ CanCreate: recordArtifactsCanCreate }),
        };
      }
      return undefined;
    }),
    EntityByID: vi.fn((id: string) => (id === HOST_ENTITY_ID ? { ID: HOST_ENTITY_ID, Name: 'Projects' } : undefined)),
    GetEntityObject: vi.fn(async (entityName: string, _user: UserInfo) => {
      if (entityName === 'MJ: Artifacts') return artifact as unknown as MJArtifactEntity;
      if (entityName === 'MJ: Artifact Versions') return version as unknown as MJArtifactVersionEntity;
      if (entityName === 'MJ: Record Artifacts') return recordArtifact;
      if (entityName === 'MJ: Collection Artifacts') return collectionArtifact;
      throw new Error(`Unexpected entity '${entityName}'`);
    }),
  } as unknown as IMetadataProvider;

  return {
    provider,
    artifact,
    version,
    recordArtifact,
    collectionArtifact,
    setRecordArtifactsCanCreate: (allowed: boolean) => {
      recordArtifactsCanCreate = allowed;
    },
  };
}

function stubArtifactType(): void {
  const fakeType = {
    ID: ARTIFACT_TYPE_ID,
    Name: 'Markdown Document',
    DriverClass: 'MarkdownArtifactViewerPlugin',
    ToolLibraryClass: null,
  } as unknown as MJArtifactTypeEntity;
  vi.spyOn(GovernedArtifactService.Instance, 'ResolveArtifactType').mockResolvedValue(fakeType);
  vi.spyOn(GovernedArtifactService.Instance, 'EmitAgentPresence').mockResolvedValue(undefined);
  vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue([fakeType]);
}

describe('GovernedArtifactService.CreateGovernedArtifact delegation and record linking', () => {
  afterEach(() => {
    ArtifactPermissionEngine.Instance.UnregisterDelegate('Projects');
    vi.restoreAllMocks();
  });

  it('stamps DelegateEntityID and DelegateRecordID when caller has CanEdit on host record and passes exact arguments to ResolveDelegatedRecordPermissions', async () => {
    stubArtifactType();
    const { provider, artifact, recordArtifact } = makeFakeEntities();
    const user = makeUser();
    const permSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveDelegatedRecordPermissions').mockResolvedValue({
      ArtifactID: '',
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: true,
      Source: 'Delegate',
      Reason: 'Allowed by host record delegate.',
    });

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: user,
      title: 'Project Brief',
      artifactType: 'Markdown Document',
      content: '# Overview',
      delegateEntityName: 'Projects',
      delegateRecordId: HOST_RECORD_ID,
    });

    expect(outcome.success).toBe(true);
    expect(outcome.artifactId).toBe(ARTIFACT_ID);
    expect(outcome.recordArtifactId).toBeUndefined();
    expect(permSpy).toHaveBeenCalledWith(provider, HOST_ENTITY_ID, HOST_RECORD_ID, user, {
      RequireRegisteredDelegate: true,
    });
    expect(artifact.DelegateEntityID).toBe(HOST_ENTITY_ID);
    expect(artifact.DelegateRecordID).toBe(HOST_RECORD_ID);
    expect(artifact.Save).toHaveBeenCalledTimes(1);
    expect(recordArtifact.Save).not.toHaveBeenCalled();
  });

  it('stamps delegate fields and calls LinkArtifactToRecord with explicit contextUser when linkToRecord is true', async () => {
    stubArtifactType();
    const { provider, artifact, recordArtifact } = makeFakeEntities();
    const user = makeUser();
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveDelegatedRecordPermissions').mockResolvedValue({
      ArtifactID: '',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Delegate',
      Reason: 'Allowed by host record delegate.',
    });

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: user,
      title: 'Project Playbook',
      artifactType: 'Markdown Document',
      content: '# Playbook',
      delegateEntityName: 'Projects',
      delegateRecordId: HOST_RECORD_ID,
      linkToRecord: true,
      linkRole: 'Primary',
    });

    expect(outcome.success).toBe(true);
    expect(outcome.recordArtifactId).toBe(RECORD_ARTIFACT_ID);
    expect(artifact.DelegateEntityID).toBe(HOST_ENTITY_ID);
    expect(artifact.DelegateRecordID).toBe(HOST_RECORD_ID);
    expect(recordArtifact.EntityID).toBe(HOST_ENTITY_ID);
    expect(recordArtifact.RecordID).toBe(HOST_RECORD_ID);
    expect(recordArtifact.ArtifactID).toBe(ARTIFACT_ID);
    expect(recordArtifact.Role).toBe('Primary');
    expect(recordArtifact.LinkedByUserID).toBe(USER_ID);
    expect(recordArtifact.Save).toHaveBeenCalledTimes(1);
    expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: Record Artifacts', user);
  });

  it('refuses fail-closed with explicit update-denied message when real engine grants CanRead but denies CanEdit (zero orphan artifacts)', async () => {
    stubArtifactType();
    const { provider, artifact, version } = makeFakeEntities();
    class ReadOnlyProjectsDelegate extends BaseArtifactPermissionDelegate {
      public override async CanRead(_ctx: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return 'Allow';
      }
      public override async CanEdit(_ctx: ArtifactDelegateContext, _user: UserInfo): Promise<DelegatePermissionDecision> {
        return 'Deny';
      }
    }
    ArtifactPermissionEngine.Instance.RegisterDelegate('Projects', new ReadOnlyProjectsDelegate());

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: makeUser(),
      title: 'Unauthorized Brief',
      artifactType: 'Markdown Document',
      delegateEntityName: 'Projects',
      delegateRecordId: HOST_RECORD_ID,
      linkToRecord: true,
    });

    expect(outcome.success).toBe(false);
    expect(outcome.errorMessage).toContain('Permission denied: user lacks update access to Projects');
    expect(outcome.errorMessage).not.toContain('Permissions resolved via');
    expect(artifact.Save).not.toHaveBeenCalled();
    expect(version.Save).not.toHaveBeenCalled();
  });

  it('refuses fail-closed through real ResolveDelegatedRecordPermissions for non-System callers on unregistered host entities (matching MJArtifactEntityServer)', async () => {
    stubArtifactType();
    const { provider, artifact, version } = makeFakeEntities();

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: makeUser(),
      title: 'Unregistered Host Brief',
      artifactType: 'Markdown Document',
      delegateEntityName: 'Projects',
      delegateRecordId: HOST_RECORD_ID,
      linkToRecord: true,
    });

    expect(outcome.success).toBe(false);
    expect(outcome.errorMessage).toContain('registered artifact permission delegate');
    expect(artifact.Save).not.toHaveBeenCalled();
    expect(version.Save).not.toHaveBeenCalled();
  });

  it('pre-checks MJ: Record Artifacts CanCreate when linkToRecord is true before persisting artifact', async () => {
    stubArtifactType();
    const { provider, artifact, version, setRecordArtifactsCanCreate } = makeFakeEntities();
    setRecordArtifactsCanCreate(false);
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveDelegatedRecordPermissions').mockResolvedValue({
      ArtifactID: '',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Delegate',
      Reason: 'Allowed by host record delegate.',
    });

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: makeUser(),
      title: 'No Link Create Perm',
      artifactType: 'Markdown Document',
      delegateEntityName: 'Projects',
      delegateRecordId: HOST_RECORD_ID,
      linkToRecord: true,
    });

    expect(outcome.success).toBe(false);
    expect(outcome.errorMessage).toContain('MJ: Record Artifacts');
    expect(artifact.Save).not.toHaveBeenCalled();
    expect(version.Save).not.toHaveBeenCalled();
  });

  it('refuses fail-closed on half-specified delegate pair, linkToRecord without delegate, or unknown delegate entity', async () => {
    stubArtifactType();
    const { provider, artifact } = makeFakeEntities();
    const user = makeUser();

    const missingRecordId = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: user,
      title: 'Test',
      artifactType: 'Markdown Document',
      delegateEntityName: 'Projects',
    });
    expect(missingRecordId.success).toBe(false);
    expect(missingRecordId.errorMessage).toContain('provided together');

    const linkWithoutDelegate = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: user,
      title: 'Test',
      artifactType: 'Markdown Document',
      linkToRecord: true,
    });
    expect(linkWithoutDelegate.success).toBe(false);
    expect(linkWithoutDelegate.errorMessage).toContain('linkToRecord requires');

    const unknownEntity = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: user,
      title: 'Test',
      artifactType: 'Markdown Document',
      delegateEntityName: 'UnknownEntity',
      delegateRecordId: HOST_RECORD_ID,
    });
    expect(unknownEntity.success).toBe(false);
    expect(unknownEntity.errorMessage).toContain('not found in metadata');
    expect(artifact.Save).not.toHaveBeenCalled();
  });

  it('rolls back collection link, version, and artifact when LinkArtifactToRecord fails', async () => {
    stubArtifactType();
    vi.spyOn(GovernedArtifactService.Instance, 'CheckCollectionPermission').mockResolvedValue({
      allowed: true,
      environmentId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });
    const { provider, artifact, version, recordArtifact, collectionArtifact } = makeFakeEntities();
    recordArtifact.Save.mockResolvedValue(false);
    recordArtifact.LatestResult.CompleteMessage = 'FK constraint failed';
    vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveDelegatedRecordPermissions').mockResolvedValue({
      ArtifactID: '',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Delegate',
      Reason: 'Allowed by host record delegate.',
    });

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: makeUser(),
      title: 'Rollback Test',
      artifactType: 'Markdown Document',
      collectionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      delegateEntityName: 'Projects',
      delegateRecordId: HOST_RECORD_ID,
      linkToRecord: true,
    });

    expect(outcome.success).toBe(false);
    expect(outcome.errorMessage).toContain('FK constraint failed');
    expect(collectionArtifact.Delete).toHaveBeenCalledTimes(1);
    expect(version.Delete).toHaveBeenCalledTimes(1);
    expect(artifact.Delete).toHaveBeenCalledTimes(1);
  });

  it('preserves existing non-delegated behavior when delegate params are omitted', async () => {
    stubArtifactType();
    const { provider, artifact } = makeFakeEntities();
    const permSpy = vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolveDelegatedRecordPermissions');

    const outcome = await GovernedArtifactService.Instance.CreateGovernedArtifact({
      provider,
      contextUser: makeUser(),
      title: 'Plain Doc',
      artifactType: 'Markdown Document',
      content: '# Hello',
    });

    expect(outcome.success).toBe(true);
    expect(permSpy).not.toHaveBeenCalled();
    expect(artifact.DelegateEntityID).toBeNull();
    expect(artifact.DelegateRecordID).toBeNull();
    // Ensure coreEntities barrel export still exposes LinkArtifactToRecord cleanly
    expect(typeof coreEntities.LinkArtifactToRecord).toBe('function');
  });
});
