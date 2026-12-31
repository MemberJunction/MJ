import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, type RunViewResult, UserInfo } from '@memberjunction/core';
import {
  CreateGuestShareLinkOperation,
  MJArtifactEntity,
  RevokeGuestShareLinkOperation,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJButtonDirective, MJConfirmService } from '@memberjunction/ng-ui-components';
import { click, query, renderComponentFixture, text } from '@memberjunction/ng-test-utils';
import { ArtifactShareModalComponent, DetectVideoProductionCapturedData } from './artifact-share-modal.component';
import { ArtifactPermissionService, type ArtifactPermission } from '../../services/artifact-permission.service';
import type { UserSearchResult } from '../shared/user-picker.component';

@Component({
  selector: 'mj-window',
  standalone: true,
  template: '<div class="stub-window"><ng-content></ng-content></div>',
})
class StubWindowComponent {
  @Input() public Title = '';
  @Input() public Width = 600;
  @Input() public Height = 500;
  @Input() public MinWidth = 400;
  @Input() public MinHeight = 400;
  @Input() public Visible = false;
  @Output() public Close = new EventEmitter<void>();
}

@Component({
  selector: 'mj-empty-state',
  standalone: true,
  template: '<div class="stub-empty-state">{{ Title }}</div>',
})
class StubEmptyStateComponent {
  @Input() public Icon = '';
  @Input() public Title = '';
  @Input() public Size = '';
}

@Component({
  selector: 'mj-user-picker',
  standalone: true,
  template: '<div class="stub-user-picker"></div>',
})
class StubUserPickerComponent {
  @Input() public currentUser: UserInfo | null = null;
  @Input() public excludeUserIds: string[] = [];
  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public userSelected = new EventEmitter<UserSearchResult>();
}

const TEST_USER = {
  ID: 'user-owner-1',
  Name: 'Amith',
  Email: 'amith@example.com',
} as UserInfo;

const TEST_ARTIFACT = {
  ID: 'art-share-1',
  Name: 'Executive Deck',
  UserID: TEST_USER.ID,
} as MJArtifactEntity;

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
  await new Promise((r) => setTimeout(r, 10));
}

interface MockGuestShareLinkSummary {
  ID: string;
  MagicLinkInviteID?: string;
  ArtifactID: string;
  ArtifactVersionID?: string | null;
  Label?: string | null;
  ShareMode: string;
  ExpiresAt?: string | null;
  RevokedAt?: string | null;
  CreatedAt?: string | null;
}

describe('ArtifactShareModalComponent (DOM — Guest Share Links & Setter Reload)', () => {
  let activeLinks: MockGuestShareLinkSummary[];
  let confirmDeleteMock: ReturnType<typeof vi.fn>;
  let permissionServiceMock: {
    loadPermissions: ReturnType<typeof vi.fn>;
    isOwner: ReturnType<typeof vi.fn>;
    checkPermission: ReturnType<typeof vi.fn>;
    validatePermissions: ReturnType<typeof vi.fn>;
    getAvailablePermissions: ReturnType<typeof vi.fn>;
    grantPermission: ReturnType<typeof vi.fn>;
    updatePermission: ReturnType<typeof vi.fn>;
    revokePermission: ReturnType<typeof vi.fn>;
  };
  let mockProvider: IMetadataProvider & { ExecuteGQL: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    activeLinks = [
      {
        ID: 'link-existing-1',
        MagicLinkInviteID: 'invite-existing-1',
        ArtifactID: TEST_ARTIFACT.ID,
        ArtifactVersionID: 'ver-1',
        Label: 'Client Preview',
        ShareMode: 'Frozen',
        ExpiresAt: '2027-01-01T00:00:00.000Z',
        RevokedAt: null,
        CreatedAt: '2026-11-10T00:00:00.000Z',
      },
    ];

    confirmDeleteMock = vi.fn().mockResolvedValue(true);
    permissionServiceMock = {
      loadPermissions: vi.fn().mockResolvedValue([]),
      isOwner: vi.fn().mockResolvedValue(true),
      checkPermission: vi.fn().mockResolvedValue(true),
      validatePermissions: vi.fn().mockReturnValue(true),
      getAvailablePermissions: vi.fn().mockReturnValue(['Read', 'Share', 'Edit']),
      grantPermission: vi.fn().mockResolvedValue(undefined),
      updatePermission: vi.fn().mockResolvedValue(true),
      revokePermission: vi.fn().mockResolvedValue(true),
    };

    const executeGqlMock = vi.fn(async () => ({
      ListArtifactGuestShareLinks: {
        Success: true,
        Links: activeLinks,
      },
    }));
    mockProvider = {
      Entities: [],
      EntityByName: () => undefined,
      ExecuteGQL: executeGqlMock,
    } as Partial<IMetadataProvider> & { ExecuteGQL: typeof executeGqlMock } as typeof mockProvider;

    TestBed.overrideComponent(ArtifactShareModalComponent, {
      set: {
        imports: [
          FormsModule,
          MJButtonDirective,
          StubWindowComponent,
          StubEmptyStateComponent,
          StubUserPickerComponent,
        ],
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function renderModal(isOpen = true, artifact: MJArtifactEntity | null = TEST_ARTIFACT) {
    return renderComponentFixture(ArtifactShareModalComponent, {
      providers: [
        { provide: ArtifactPermissionService, useValue: permissionServiceMock },
        { provide: MJConfirmService, useValue: { ConfirmDelete: confirmDeleteMock } },
      ],
      inputs: {
        CurrentUser: TEST_USER,
        Provider: mockProvider,
        Artifact: artifact,
        IsOpen: isOpen,
      },
      autoDetect: true,
    });
  }

  it('loads permissions and active MJ: Artifact Guest Share Links when opened via @Input setters without ngOnChanges', async () => {
    const f = renderModal(false, null);
    expect(permissionServiceMock.loadPermissions).not.toHaveBeenCalled();

    f.componentRef.setInput('Artifact', TEST_ARTIFACT);
    f.componentRef.setInput('IsOpen', true);
    await flushMicrotasks();
    f.detectChanges();

    expect(permissionServiceMock.loadPermissions).toHaveBeenCalledWith(
      TEST_ARTIFACT.ID,
      TEST_USER,
      f.componentInstance.ProviderToUse,
    );
    expect(text(f, '[data-testid="guest-link-row-link-existing-1"]')).toContain('Client Preview');
  });

  it('creates an external guest link with label + expiry, shows one-time URL banner, copies to clipboard, and handles clipboard errors', async () => {
    const createNotifSpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      Object.assign(Object.create(MJNotificationService.prototype) as MJNotificationService, {
        CreateSimpleNotification: createNotifSpy,
      }),
    );

    vi.spyOn(CreateGuestShareLinkOperation.prototype, 'Execute').mockImplementation(async (input) => {
      const created: MockGuestShareLinkSummary = {
        ID: 'link-new-2',
        MagicLinkInviteID: 'invite-new-2',
        ArtifactID: input.ArtifactID,
        ArtifactVersionID: 'ver-2',
        Label: input.Label ?? 'External',
        ShareMode: 'Frozen',
        ExpiresAt: '2027-02-01T00:00:00.000Z',
        RevokedAt: null,
        CreatedAt: '2026-11-15T12:00:00.000Z',
      };
      activeLinks = [created, ...activeLinks];
      return {
        Success: true,
        Output: {
          LinkID: 'link-new-2',
          Token: 'raw-guest-tok',
          ShareUrlPath: '/magic-link/redeem?token=raw-guest-tok',
          ExpiresAt: '2027-02-01T00:00:00.000Z',
          ArtifactID: input.ArtifactID,
          VersionID: 'ver-2',
          ArtifactVersionID: 'ver-2',
          VersionNumber: 2,
          ShareMode: 'Frozen',
        },
      };
    });

    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const f = renderModal(true);
    await flushMicrotasks();
    f.detectChanges();

    const labelInput = query(f, '[data-testid="guest-link-label-input"]') as HTMLInputElement | null;
    expect(labelInput).not.toBeNull();
    labelInput!.value = 'Investor Update';
    labelInput!.dispatchEvent(new Event('input'));
    f.componentInstance.GuestLinkExpiryHours = 72;
    await flushMicrotasks();
    f.detectChanges();

    click(f, '[data-testid="create-guest-link-btn"]');
    await flushMicrotasks();
    f.detectChanges();

    expect(CreateGuestShareLinkOperation.prototype.Execute).toHaveBeenCalledWith(
      {
        ArtifactID: TEST_ARTIFACT.ID,
        ExpiresInHours: 72,
        Label: 'Investor Update',
      },
      expect.any(Object),
    );
    expect(query(f, '[data-testid="guest-link-created-banner"]')).not.toBeNull();
    expect(text(f, '[data-testid="guest-link-created-banner"]')).toContain('/magic-link/redeem?token=raw-guest-tok');

    // Copy succeeds
    click(f, '[data-testid="copy-new-guest-link-btn"]');
    await flushMicrotasks();
    expect(writeTextMock).toHaveBeenCalledWith(expect.stringContaining('/magic-link/redeem?token=raw-guest-tok'));

    // Copy rejection notifies user safely
    writeTextMock.mockRejectedValueOnce(new Error('NotAllowedError'));
    const copiedOk = await f.componentInstance.CopyGuestShareUrl(f.componentInstance.NewlyCreatedGuestLinkUrl);
    expect(copiedOk).toBe(false);
    expect(createNotifSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to copy'),
      'error',
      5000,
    );
  });

  it('revokes a guest share link via ConfirmDelete + RevokeGuestShareLinkOperation and removes the row', async () => {
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      Object.assign(Object.create(MJNotificationService.prototype) as MJNotificationService, {
        CreateSimpleNotification: vi.fn(),
      }),
    );
    const revokeSpy = vi.spyOn(RevokeGuestShareLinkOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { Revoked: true, LinkID: 'link-existing-1', RevokedAt: '2026-11-15T12:05:00.000Z' },
    });

    const f = renderModal(true);
    await flushMicrotasks();
    f.detectChanges();

    expect(query(f, '[data-testid="guest-link-row-link-existing-1"]')).not.toBeNull();

    click(f, '[data-testid="revoke-guest-link-link-existing-1"]');
    await flushMicrotasks();
    f.detectChanges();

    expect(confirmDeleteMock).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith(
      {
        ArtifactID: TEST_ARTIFACT.ID,
        VersionID: 'ver-1',
        LinkID: 'link-existing-1',
      },
      { provider: f.componentInstance.ProviderToUse },
    );
    expect(query(f, '[data-testid="guest-link-row-link-existing-1"]')).toBeNull();
  });

  it('loads active guest share links via ListArtifactGuestShareLinks GraphQL query when provider supports ExecuteGQL (UI role safe)', async () => {
    const f = renderModal(true, null);
    const executeGqlMock = vi.fn(async () => ({
      ListArtifactGuestShareLinks: {
        Success: true,
        Links: [
          {
            ID: 'gql-link-1',
            ArtifactID: TEST_ARTIFACT.ID,
            ArtifactVersionID: 'ver-9',
            Label: 'External Reviewer',
            ShareMode: 'Frozen',
            ExpiresAt: '2026-12-10T00:00:00.000Z',
            RevokedAt: null,
            CreatedAt: '2026-11-15T12:00:00.000Z',
          },
        ],
      },
    }));
    f.componentInstance.Provider = {
      Entities: [],
      EntityByName: () => undefined,
      ExecuteGQL: executeGqlMock,
    } as Partial<IMetadataProvider> & { ExecuteGQL: typeof executeGqlMock } as typeof f.componentInstance.Provider;

    f.componentRef.setInput('Artifact', TEST_ARTIFACT);
    await flushMicrotasks();
    f.detectChanges();

    expect(executeGqlMock).toHaveBeenCalledTimes(1);
    expect(f.componentInstance.GuestLinks).toHaveLength(1);
    expect(f.componentInstance.GuestLinks[0].ID).toBe('gql-link-1');
    expect(f.componentInstance.GuestLinks[0].Label).toBe('External Reviewer');
  });

  it('surfaces loading, historical-version captured-data warning, unavailable fallback, and disables guest links for Video Production artifacts (H6, L1, L2)', async () => {
    const videoSpecWithData = JSON.stringify({
      SpecVersion: '1.0',
      Status: 'Delivered',
      DataBindings: [{ Key: 'rev_q3', Source: { Kind: 'Query', QueryID: 'Q-1' }, Shape: 'Scalar' }],
      DataSnapshot: {
        AsOf: '2026-12-28T10:00:00.000Z',
        Sources: ['Query:Q-1'],
        Inline: { rev_q3: 4200000 },
      },
    });
    expect(DetectVideoProductionCapturedData(videoSpecWithData)).toEqual({
      BindingCount: 1,
      HasInlineSnapshot: true,
      HasFileSnapshot: false,
      HasCapturedSnapshot: true,
      AsOf: '2026-12-28T10:00:00.000Z',
      Sources: ['Query:Q-1'],
      AffectedVersionNumbers: [],
    });

    const videoArtifact = {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Q4 Board Video',
      UserID: TEST_USER.ID,
      Type: 'Video Production',
      TypeID: '2E23F219-E790-4A77-9C86-CB19C711B71E',
    } as MJArtifactEntity;

    // 1. Delayed response: while pending, CapturedDataCheckState === 'loading' and sharing actions are gated
    let resolveDelayed!: (value: RunViewResult<{ VersionNumber: number; Content: string }>) => void;
    const delayedPromise = new Promise<RunViewResult<{ VersionNumber: number; Content: string }>>((resolve) => {
      resolveDelayed = resolve;
    });
    const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockReturnValueOnce(delayedPromise);

    const f = renderModal(true, videoArtifact);
    f.detectChanges();
    expect(f.componentInstance.CapturedDataCheckState).toBe('loading');
    expect(f.componentInstance.IsCapturedDataCheckPending).toBe(true);
    expect(query(f, '[data-testid="video-production-data-share-loading"]')).not.toBeNull();

    // 2. Historical version (v1) has captured data while latest version (v2) has none -> STILL warns!
    resolveDelayed({
      Success: true,
      Results: [
        { VersionNumber: 2, Content: JSON.stringify({ SpecVersion: '1.0', DataBindings: [] }) },
        { VersionNumber: 1, Content: videoSpecWithData },
      ],
      RowCount: 2,
      TotalRowCount: 2,
      ExecutionTime: 1,
      ErrorMessage: '',
    });
    await flushMicrotasks();
    f.detectChanges();

    expect(f.componentInstance.CapturedDataCheckState).toBe('captured');
    expect(f.componentInstance.CapturedDataWarning?.AffectedVersionNumbers).toEqual([1]);
    const warningEl = query(f, '[data-testid="video-production-data-share-warning"]');
    expect(warningEl).not.toBeNull();
    expect(warningEl?.getAttribute('role')).toBe('alert');
    expect(warningEl?.textContent).toContain('author-captured data');
    expect(warningEl?.textContent).toContain('Query:Q-1');
    expect(warningEl?.textContent).toContain('v1');
    // Guest link creation is hidden for Video Production artifacts (L1)
    expect(query(f, '[data-testid="guest-links-unsupported-notice"]')).not.toBeNull();
    expect(query(f, '[data-testid="create-guest-link-btn"]')).toBeNull();

    // 3. Query failure -> conservative 'unavailable' warning banner (never silently clears!)
    runViewSpy.mockResolvedValueOnce({
      Success: false,
      Results: [],
      RowCount: 0,
      TotalRowCount: 0,
      ExecutionTime: 1,
      ErrorMessage: 'Temporary DB timeout',
    });
    f.componentRef.setInput('Artifact', {
      ...videoArtifact,
      ID: '22222222-2222-4222-8222-222222222222',
    } as MJArtifactEntity);
    await flushMicrotasks();
    f.detectChanges();

    expect(f.componentInstance.CapturedDataCheckState).toBe('unavailable');
    expect(query(f, '[data-testid="video-production-data-share-unavailable"]')).not.toBeNull();

    // 4. Video Production with zero captured data across all versions -> clear state, no warning
    runViewSpy.mockResolvedValueOnce({
      Success: true,
      Results: [
        {
          VersionNumber: 1,
          Content: JSON.stringify({
            SpecVersion: '1.0',
            Status: 'Delivered',
            DataBindings: [],
          }),
        },
      ],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 1,
      ErrorMessage: '',
    });
    f.componentRef.setInput('Artifact', {
      ...videoArtifact,
      ID: '33333333-3333-4333-8333-333333333333',
    } as MJArtifactEntity);
    await flushMicrotasks();
    f.detectChanges();

    expect(f.componentInstance.CapturedDataCheckState).toBe('clear');
    expect(query(f, '[data-testid="video-production-data-share-warning"]')).toBeNull();
    expect(query(f, '[data-testid="video-production-data-share-unavailable"]')).toBeNull();

    // 5. Uninspectable (null/malformed) historical version produces 'unavailable' rather than 'clear' (M6)
    runViewSpy.mockResolvedValueOnce({
      Success: true,
      Results: [
        { VersionNumber: 2, Content: JSON.stringify({ SpecVersion: '1.0', DataBindings: [] }) },
        { VersionNumber: 1, Content: null },
      ],
      RowCount: 2,
      TotalRowCount: 2,
      ExecutionTime: 1,
      ErrorMessage: '',
    });
    f.componentRef.setInput('Artifact', {
      ...videoArtifact,
      ID: '44444444-4444-4444-8444-444444444444',
    } as MJArtifactEntity);
    await flushMicrotasks();
    f.detectChanges();
    expect(f.componentInstance.CapturedDataCheckState).toBe('unavailable');
    expect(query(f, '[data-testid="video-production-data-share-unavailable"]')).not.toBeNull();
  });

  it('cancels a pending permission grant when the modal switches to another artifact mid-flight (H4)', async () => {
    const f = renderModal(true);
    await flushMicrotasks();

    const modal = f.componentInstance;
    modal.OnUserSelected({
      id: 'recipient-1',
      name: 'Recipient',
      email: 'r@example.com',
      firstName: 'Recipient',
      lastName: '',
    });

    const pending = modal.OnAddUser();
    const nextId = '22222222-2222-4222-8222-222222222222';
    f.componentRef.setInput('Artifact', {
      ID: nextId,
      Type: 'Video Production',
      TypeID: '2E23F219-E790-4A77-9C86-CB19C711B71E',
      Name: 'New Video',
      UserID: TEST_USER.ID,
    } as MJArtifactEntity);

    await pending;

    expect(permissionServiceMock.grantPermission).not.toHaveBeenCalled();
  });

  it('clears previous permissions synchronously on artifact switch, rejects cross-artifact revokes, and respects false mutation returns (Round 3 H5 + M3 + M4)', async () => {
    const createNotifSpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      Object.assign(Object.create(MJNotificationService.prototype) as MJNotificationService, {
        CreateSimpleNotification: createNotifSpy,
      }),
    );

    const permA = {
      id: 'permission-A',
      artifactId: TEST_ARTIFACT.ID,
      userId: 'user-2',
      userName: 'Bob',
      canRead: true,
      canEdit: false,
      canShare: false,
      sharedByUserId: TEST_USER.ID,
      sharedByUserName: 'Alice',
      sharedAt: new Date(),
      isEditing: false,
      editingPermissions: { canRead: true, canEdit: false, canShare: false },
    };

    let resolveBLoad: ((rows: typeof permA[]) => void) | null = null;
    permissionServiceMock.loadPermissions
      .mockResolvedValueOnce([permA])
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveBLoad = resolve;
      }));

    const f = renderModal(true);
    await flushMicrotasks();
    f.detectChanges();
    expect(f.componentInstance.Permissions).toHaveLength(1);

    // Switch to artifact B while B's permissions are still loading -> A's rows MUST be cleared immediately (H5)
    const artifactB = {
      ...TEST_ARTIFACT,
      ID: '22222222-2222-4222-8222-222222222222',
      Name: 'Artifact B',
    } as MJArtifactEntity;
    f.componentRef.setInput('Artifact', artifactB);
    f.detectChanges();
    expect(f.componentInstance.Permissions).toEqual([]);
    expect(f.componentInstance.CanModifyPermissions).toBe(false);
    expect(f.componentInstance.IsLoadingPermissions).toBe(true);

    // Attempting to revoke permA while artifact B is active must be rejected without calling service (H5)
    await f.componentInstance.OnRevokePermission(permA);
    expect(permissionServiceMock.revokePermission).not.toHaveBeenCalled();

    // Finish loading B with a B-owned permission
    const permB = { ...permA, id: 'permission-B', artifactId: artifactB.ID };
    resolveBLoad!([permB]);
    await flushMicrotasks();
    f.detectChanges();

    // M4: revokePermission returning false MUST NOT emit Saved
    const savedSpy = vi.fn();
    f.componentInstance.Saved.subscribe(savedSpy);
    permissionServiceMock.revokePermission.mockResolvedValueOnce(false);
    await f.componentInstance.OnRevokePermission(permB);
    expect(savedSpy).not.toHaveBeenCalled();

    // M3 + R4-M2: During final loadPermissions reload after revoke, a second concurrent revoke is blocked AND switching artifacts does NOT emit Saved
    let resolvePostRevokeLoad: ((rows: typeof permA[]) => void) | null = null;
    permissionServiceMock.revokePermission.mockResolvedValueOnce(true);
    permissionServiceMock.loadPermissions.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePostRevokeLoad = resolve;
    }));
    const revokePending = f.componentInstance.OnRevokePermission(permB);
    await flushMicrotasks();
    // R4-M2: While post-mutation reload is pending, a second revoke call MUST be blocked!
    expect(f.componentInstance.IsShareMutationDisabled).toBe(true);
    const revokeCallsBeforeConcurrent = permissionServiceMock.revokePermission.mock.calls.length;
    await f.componentInstance.OnRevokePermission(permB);
    expect(permissionServiceMock.revokePermission.mock.calls.length).toBe(revokeCallsBeforeConcurrent);

    f.componentRef.setInput('Artifact', {
      ...TEST_ARTIFACT,
      ID: '33333333-3333-4333-8333-333333333333',
      Name: 'Artifact C',
    } as MJArtifactEntity);
    resolvePostRevokeLoad!([]);
    await revokePending;
    expect(savedSpy).not.toHaveBeenCalled();
  });

  it('clears cached one-time guest share URLs when CurrentUser changes so another principal never inherits CreatedShareUrl (Round 4 H3)', async () => {
    const createNotifSpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      Object.assign(Object.create(MJNotificationService.prototype) as MJNotificationService, {
        CreateSimpleNotification: createNotifSpy,
      }),
    );

    vi.spyOn(CreateGuestShareLinkOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        LinkID: 'link-new-2',
        MagicLinkInviteID: 'invite-new-2',
        ArtifactID: TEST_ARTIFACT.ID,
        VersionID: 'ver-1',
        VersionNumber: 1,
        Token: 'secret-token-for-alice',
        ShareUrlPath: '/magic-link/redeem?token=secret-token-for-alice',
        ShareMode: 'Frozen',
        ExpiresAt: '2027-02-01T00:00:00.000Z',
      },
    });

    const f = renderModal(true);
    await flushMicrotasks();
    f.detectChanges();

    activeLinks = [
      ...activeLinks,
      {
        ID: 'link-new-2',
        MagicLinkInviteID: 'invite-new-2',
        ArtifactID: TEST_ARTIFACT.ID,
        ArtifactVersionID: 'ver-1',
        Label: 'Alice Private Link',
        ShareMode: 'Frozen',
        ExpiresAt: '2027-02-01T00:00:00.000Z',
        RevokedAt: null,
        CreatedAt: '2026-11-11T00:00:00.000Z',
      },
    ];
    await f.componentInstance.CreateGuestShareLink();
    await flushMicrotasks();
    const aliceUrl = f.componentInstance.GuestLinks.find((l) => l.ID === 'link-new-2')?.CreatedShareUrl ?? null;
    expect(aliceUrl).toContain('secret-token-for-alice');

    // Switching CurrentUser to a different principal MUST clear cached one-time URLs AND banner,
    // AND CopyGuestShareUrl(aliceUrl) MUST return false without touching clipboard (R7-H2)!
    const writeSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeSpy },
      configurable: true,
    });
    f.componentRef.setInput('CurrentUser', new UserInfo(undefined, { ID: 'new-user', Name: 'Bob', Email: 'bob@example.com' }));
    await flushMicrotasks();
    const row = f.componentInstance.GuestLinks.find((l) => l.ID === 'link-new-2');
    expect(row?.CreatedShareUrl).toBeNull();
    expect(f.componentInstance.NewlyCreatedGuestLinkUrl).toBeNull();
    expect(await f.componentInstance.CopyGuestShareUrl(aliceUrl)).toBe(false);
    expect(writeSpy).not.toHaveBeenCalled();

    // Round 7 H2: In-place principal change while modal stays open purges guest row & copy button on CD!
    await f.componentInstance.CreateGuestShareLink();
    await flushMicrotasks();
    f.detectChanges();
    expect(query(f, '[data-testid="copy-guest-link-link-new-2"]')).not.toBeNull();
    Object.defineProperty(mockProvider, 'CurrentUser', {
      value: new UserInfo(undefined, { ID: 'open-switch-user', Name: 'Dave', Email: 'dave@example.com' }),
      configurable: true,
      writable: true,
    });
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    expect(query(f, '[data-testid="copy-guest-link-link-new-2"]')).toBeNull();
    expect(query(f, '[data-testid="guest-link-created-banner"]')).toBeNull();
    expect(f.componentInstance.NewlyCreatedGuestLinkUrl).toBeNull();
    await flushMicrotasks();

    // Round 5 H3 + Round 6 H2: Mutating principal in-place (without triggering @Input setter) and reopening
    // MUST synchronously purge materialized GuestLinks copy buttons & banner even while permission reload is pending!
    await f.componentInstance.CreateGuestShareLink();
    await flushMicrotasks();
    expect(f.componentInstance.NewlyCreatedGuestLinkUrl).toContain('secret-token-for-alice');
    f.componentRef.setInput('IsOpen', false);
    Object.defineProperty(mockProvider, 'CurrentUser', {
      value: new UserInfo(undefined, { ID: 'in-place-user', Name: 'Carol', Email: 'carol@example.com' }),
      configurable: true,
      writable: true,
    });
    let finishIsOwner!: (value: boolean) => void;
    permissionServiceMock.isOwner.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finishIsOwner = resolve;
      }),
    );
    f.componentRef.setInput('IsOpen', true);
    await flushMicrotasks();
    f.detectChanges();
    const copyBtnDuringPendingReload = query(f, '[data-testid="copy-guest-link-link-new-2"]');
    finishIsOwner(false);
    await flushMicrotasks();
    f.detectChanges();
    expect(copyBtnDuringPendingReload).toBeNull();
    expect(f.componentInstance.NewlyCreatedGuestLinkUrl).toBeNull();
    expect(query(f, '[data-testid="guest-link-created-banner"]')).toBeNull();
  });

  it('releases IsMutatingPermissions when modal closes during a pending confirmation or reload so reopening works cleanly (Round 5 M1)', async () => {
    const perm = {
      id: 'perm-close-1',
      artifactId: TEST_ARTIFACT.ID,
      userId: 'user-2',
      userName: 'Bob',
      canRead: true,
      canEdit: false,
      canShare: false,
      sharedByUserId: TEST_USER.ID,
      sharedByUserName: 'Alice',
      sharedAt: new Date(),
      isEditing: false,
      editingPermissions: { canRead: true, canEdit: false, canShare: false },
    };
    permissionServiceMock.loadPermissions.mockResolvedValue([perm]);

    let resolveConfirm: ((val: boolean) => void) | null = null;
    confirmDeleteMock.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolveConfirm = resolve;
    }));

    const f = renderModal(true);
    await flushMicrotasks();
    f.detectChanges();

    // Start revoke, close modal while confirmation is still pending, reopen same artifact
    const pendingRevoke = f.componentInstance.OnRevokePermission(perm);
    expect(f.componentInstance.IsMutatingPermissions).toBe(true);
    f.componentRef.setInput('IsOpen', false);
    f.componentRef.setInput('IsOpen', true);
    await flushMicrotasks();
    f.detectChanges();

    expect(f.componentInstance.IsMutatingPermissions).toBe(false);
    expect(f.componentInstance.IsShareMutationDisabled).toBe(false);

    // Resolving the stale confirmation must NOT lock or mutate anything
    resolveConfirm!(true);
    await pendingRevoke;
    expect(permissionServiceMock.revokePermission).not.toHaveBeenCalled();
    expect(f.componentInstance.IsMutatingPermissions).toBe(false);
  });

  it('classifies malformed nested DataSnapshot.Inline arrays as unavailable and discards stale clear results when Provider changes mid-flight (Round 3 M6 + M7)', async () => {
    const videoArtifact = {
      ID: '55555555-5555-4555-8555-555555555555',
      Type: 'Video Production',
      TypeID: '2E23F219-E790-4A77-9C86-CB19C711B71E',
      Name: 'Malformed Snapshot Video',
      UserID: TEST_USER.ID,
    } as MJArtifactEntity;

    // M6: malformed nested DataSnapshot.Inline array MUST NOT classify as 'clear'
    const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({
      Success: true,
      Results: [
        {
          VersionNumber: 1,
          Content: JSON.stringify({ DataSnapshot: { Inline: [{ amount: 3 }] } }),
        },
      ],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 1,
      ErrorMessage: '',
    });

    const f = renderModal(true, videoArtifact);
    await flushMicrotasks();
    f.detectChanges();
    expect(f.componentInstance.CapturedDataCheckState).toBe('unavailable');

    // M7: Switching Provider while inspection is pending rejects the old provider's 'clear' result and re-runs!
    let resolveProviderA: ((val: RunViewResult) => void) | null = null;
    runViewSpy
      .mockImplementationOnce(
        () =>
          new Promise<RunViewResult>((resolve) => {
            resolveProviderA = resolve;
          }),
      )
      .mockResolvedValueOnce({
        Success: true,
        Results: [
          {
            VersionNumber: 1,
            Content: JSON.stringify({
              DataSnapshot: { Inline: { revenue: [{ q: 'Q1', amount: 10 }] }, Sources: ['Sales Query'] },
            }),
          },
        ],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      });

    f.componentRef.setInput('Artifact', {
      ...videoArtifact,
      ID: '66666666-6666-4666-8666-666666666666',
    } as MJArtifactEntity);
    // Let the coalesced microtask dispatch Provider A's in-flight request before switching to Provider B.
    await Promise.resolve();
    const secondProvider = {
      Entities: [],
      EntityByName: () => undefined,
      ExecuteGQL: mockProvider.ExecuteGQL,
    } as Partial<IMetadataProvider> & { ExecuteGQL: typeof mockProvider.ExecuteGQL } as typeof mockProvider;
    f.componentRef.setInput('Provider', secondProvider);
    resolveProviderA!({
      Success: true,
      Results: [{ VersionNumber: 1, Content: JSON.stringify({ DataBindings: [] }) }],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 1,
      ErrorMessage: '',
    });
    await flushMicrotasks();
    f.detectChanges();

    expect(f.componentInstance.CapturedDataCheckState).toBe('captured');
  });

  it('prevents stale LoadGuestShareLinks responses from overwriting newer post-creation rows and cancels pending mutations on destroy (Round 8 M5 + M6)', async () => {
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      Object.assign(Object.create(MJNotificationService.prototype) as MJNotificationService, {
        CreateSimpleNotification: vi.fn(),
      }),
    );
    let resolveSlowInitialList!: (val: { ListArtifactGuestShareLinks: { Success: boolean; Links: MockGuestShareLinkSummary[] } }) => void;
    const newRow: MockGuestShareLinkSummary = {
      ID: 'link-newer-2',
      MagicLinkInviteID: 'invite-newer-2',
      ArtifactID: TEST_ARTIFACT.ID,
      ArtifactVersionID: 'ver-1',
      Label: 'Fresh Guest Link',
      ShareMode: 'Frozen',
      ExpiresAt: '2027-02-01T00:00:00.000Z',
      RevokedAt: null,
      CreatedAt: '2026-11-12T00:00:00.000Z',
    };

    mockProvider.ExecuteGQL
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlowInitialList = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ListArtifactGuestShareLinks: {
          Success: true,
          Links: [...activeLinks, newRow],
        },
      });

    vi.spyOn(CreateGuestShareLinkOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        LinkID: 'link-newer-2',
        Token: 'tok-newer-2',
        ShareUrlPath: '/magic-link/redeem?token=tok-newer-2',
        ArtifactID: TEST_ARTIFACT.ID,
        VersionID: 'ver-1',
        VersionNumber: 1,
        ShareMode: 'Frozen',
        ExpiresAt: '2027-02-01T00:00:00.000Z',
      },
    });

    const f = renderModal(true);
    await flushMicrotasks();

    // CreateGuestShareLink completes and loads the newer 2-row list BEFORE the initial 1-row list resolves:
    await f.componentInstance.CreateGuestShareLink();
    await flushMicrotasks();
    expect(f.componentInstance.GuestLinks.map((l) => l.ID)).toEqual(['link-existing-1', 'link-newer-2']);

    // Now the older 1-row response resolves late -> MUST NOT overwrite the 2-row list!
    resolveSlowInitialList({
      ListArtifactGuestShareLinks: {
        Success: true,
        Links: activeLinks,
      },
    });
    await flushMicrotasks();
    expect(f.componentInstance.GuestLinks.map((l) => l.ID)).toEqual(['link-existing-1', 'link-newer-2']);

    // R9-M11 + R10-M11: Successful revocation invalidates any earlier in-flight LoadGuestShareLinks
    // so it cannot resurrect the row AND clears IsLoadingGuestLinks so the spinner never gets stuck!
    let resolvePreRevokeList!: (val: { ListArtifactGuestShareLinks: { Success: boolean; Links: MockGuestShareLinkSummary[] } }) => void;
    mockProvider.ExecuteGQL.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreRevokeList = resolve;
        }),
    );
    vi.spyOn(RevokeGuestShareLinkOperation.prototype, 'Execute').mockResolvedValueOnce({
      Success: true,
      Output: { LinkID: 'link-newer-2', Revoked: true },
    });
    const staleListPromise = f.componentInstance.LoadGuestShareLinks();
    expect(f.componentInstance.IsLoadingGuestLinks).toBe(true);
    await f.componentInstance.RevokeGuestShareLink(f.componentInstance.GuestLinks.find((l) => l.ID === 'link-newer-2')!);
    expect(f.componentInstance.IsLoadingGuestLinks).toBe(false);
    resolvePreRevokeList({
      ListArtifactGuestShareLinks: { Success: true, Links: [...activeLinks, newRow] },
    });
    await staleListPromise;
    expect(f.componentInstance.IsLoadingGuestLinks).toBe(false);
    expect(f.componentInstance.GuestLinks.map((l) => l.ID)).toEqual(['link-existing-1']);

    // R9-M12 + R10-M12: Reopening after an in-place principal change clears draft form fields AND
    // reloads permissions using the new provider principal (Bob), NOT the stale explicit CurrentUser (Alice)!
    const bobUser = new UserInfo(undefined, { ID: 'closed-switch-user', Name: 'Bob', Email: 'bob@example.com' });
    permissionServiceMock.isOwner.mockImplementation(async (_artId: string, userId: string) => userId === TEST_USER.ID);
    permissionServiceMock.checkPermission.mockImplementation(async (_artId: string, userId: string) => userId === TEST_USER.ID);
    f.componentInstance.GuestLinkLabel = 'Secret Alice Draft';
    f.componentInstance.SelectedUser = { id: 'user-target-8', name: 'Draft User', email: 'd@example.com', firstName: 'Draft', lastName: 'User' };
    f.componentRef.setInput('IsOpen', false);
    Object.defineProperty(mockProvider, 'CurrentUser', {
      value: bobUser,
      configurable: true,
      writable: true,
    });
    f.componentRef.setInput('IsOpen', true);
    await flushMicrotasks();
    expect(f.componentInstance.GuestLinkLabel).toBe('');
    expect(f.componentInstance.SelectedUser).toBeNull();
    expect(f.componentInstance.CanModifyPermissions).toBe(false);
    expect(permissionServiceMock.isOwner).toHaveBeenLastCalledWith(
      TEST_ARTIFACT.ID,
      bobUser.ID,
      bobUser,
      mockProvider,
    );

    // Restore Alice as provider principal for remaining assertions
    Object.defineProperty(mockProvider, 'CurrentUser', {
      value: TEST_USER,
      configurable: true,
      writable: true,
    });
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    await flushMicrotasks();
    expect(f.componentInstance.CanModifyPermissions).toBe(true);

    // R8-M6: Destroying the modal while OnAddUser awaits isOwner MUST cancel grantPermission!
    let resolveOwnerCheck!: (val: boolean) => void;
    permissionServiceMock.isOwner.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveOwnerCheck = resolve;
      }),
    );
    f.componentInstance.SelectedUser = { id: 'user-target-9', name: 'Target User', email: 't@example.com', firstName: 'Target', lastName: 'User' };
    const addPromise = f.componentInstance.OnAddUser();
    f.destroy();
    resolveOwnerCheck(true);
    await addPromise;
    expect(permissionServiceMock.grantPermission).not.toHaveBeenCalled();
  });

  it('re-checks Video Production captured data before granting a share when a new version appears while modal is open (Round 10 M13)', async () => {
    const createNotifSpy = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(
      Object.assign(Object.create(MJNotificationService.prototype) as MJNotificationService, {
        CreateSimpleNotification: createNotifSpy,
      }),
    );

    const videoArtifact = {
      ID: '77777777-7777-4777-8777-777777777777',
      Name: 'Q4 Briefing',
      Type: 'Video Production',
      UserID: TEST_USER.ID,
    } as MJArtifactEntity;

    let versions: Array<{ VersionNumber: number; Content: string }> = [
      { VersionNumber: 1, Content: JSON.stringify({ SpecVersion: '1.0', DataBindings: [] }) },
    ];
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
      async <T>(): Promise<RunViewResult<T>> => ({
        Success: true,
        Results: versions as T[],
        RowCount: versions.length,
        TotalRowCount: versions.length,
        ExecutionTime: 1,
        ErrorMessage: '',
      }),
    );

    const f = renderModal(true, videoArtifact);
    await flushMicrotasks();
    expect(f.componentInstance.CapturedDataCheckState).toBe('clear');

    // A newer version containing captured data is saved while the modal remains open!
    versions = [
      {
        VersionNumber: 2,
        Content: JSON.stringify({
          SpecVersion: '1.0',
          DataBindings: [{ Key: 'arr', Source: { Kind: 'View', EntityName: 'Deals', Fields: ['Amount'] } }],
          DataSnapshot: { AsOf: '2026-12-28T00:00:00Z', Sources: ['View:Deals'], Inline: { arr: 1200000 } },
        }),
      },
      ...versions,
    ];

    f.componentInstance.SelectedUser = {
      id: 'user-target-10',
      name: 'Recipient',
      email: 'r@example.com',
      firstName: 'Recipient',
      lastName: 'User',
    };
    await f.componentInstance.OnAddUser();
    // First click MUST abort, update CapturedDataCheckState to 'captured', and warn user before granting!
    expect(permissionServiceMock.grantPermission).not.toHaveBeenCalled();
    expect(f.componentInstance.CapturedDataCheckState).toBe('captured');
    expect(createNotifSpy).toHaveBeenCalledWith(expect.stringContaining('Captured data status changed'), 'warning', 5000);

    // R11-M10: Adding a malformed version alongside an already-captured version sets HasUninspectableVersion
    // and requires re-confirmation before granting!
    versions = [{ VersionNumber: 3, Content: 'not-valid-json{{{' }, ...versions];
    await f.componentInstance.OnAddUser();
    expect(permissionServiceMock.grantPermission).not.toHaveBeenCalled();
    expect(f.componentInstance.CapturedDataWarning?.HasUninspectableVersion).toBe(true);

    // R11-H12: Clicking Cancel (OnClearSelection) while OnAddUser is in flight MUST abort before grantPermission!
    const pendingAdd = f.componentInstance.OnAddUser();
    f.componentInstance.OnClearSelection();
    await pendingAdd;
    expect(permissionServiceMock.grantPermission).not.toHaveBeenCalled();

    // Re-selecting user and confirming without cancellation succeeds and uses BypassCache: true (R11-H11):
    f.componentInstance.SelectedUser = {
      id: 'user-target-10',
      name: 'Recipient',
      email: 'r@example.com',
      firstName: 'Recipient',
      lastName: 'User',
    };
    await f.componentInstance.OnAddUser();
    expect(permissionServiceMock.grantPermission).toHaveBeenCalledTimes(1);
    const runViewSpy = vi.mocked(RunView.prototype.RunView);
    expect(runViewSpy.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({ BypassCache: true }));

    // R11-H10: Switching TenantContext.TenantID on the same provider & user invalidates scope and reloads!
    const tenantUserA = new UserInfo(undefined, { ID: TEST_USER.ID, Name: 'Amith', Email: 'amith@example.com' });
    Object.defineProperty(tenantUserA, 'TenantContext', { value: { TenantID: 'tenant-1' }, configurable: true });
    Object.defineProperty(mockProvider, 'CurrentUser', { value: tenantUserA, configurable: true, writable: true });
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    await flushMicrotasks();

    const loadCallsBeforeTenantSwitch = permissionServiceMock.loadPermissions.mock.calls.length;
    const tenantUserB = new UserInfo(undefined, { ID: TEST_USER.ID, Name: 'Amith', Email: 'amith@example.com' });
    Object.defineProperty(tenantUserB, 'TenantContext', { value: { TenantID: 'tenant-2' }, configurable: true });
    Object.defineProperty(mockProvider, 'CurrentUser', { value: tenantUserB, configurable: true, writable: true });
    f.changeDetectorRef.markForCheck();
    f.detectChanges();
    await flushMicrotasks();
    expect(permissionServiceMock.loadPermissions.mock.calls.length).toBeGreaterThan(loadCallsBeforeTenantSwitch);
  });

  it('scopes permission mutation cancellation per operation/row and refreshes reopened modal after mid-close guest-link revocation (Round 12 M13 + M14)', async () => {
    const artifact = {
      ID: '88888888-8888-4888-8888-888888888888',
      Name: 'Doc Share Test',
      Type: 'Document',
      UserID: TEST_USER.ID,
    } as MJArtifactEntity;
    let guestLinkRows: Array<Record<string, unknown>> = [
      {
        ID: '99999999-9999-4999-8999-999999999999',
        ArtifactID: artifact.ID,
        ArtifactVersionID: 'ver-1',
        Label: 'Stale Guest Link',
        ShareMode: 'PublicLink',
        Status: 'Active',
      },
    ];
    const mockProvider = {
      CurrentUser: TEST_USER,
      ExecuteGQL: vi.fn().mockImplementation(async () => ({
        ListArtifactGuestShareLinks: {
          Success: true,
          Links: [...guestLinkRows],
        },
      })),
    } as Partial<IMetadataProvider> as IMetadataProvider;

    let deferCheckPerm = false;
    let resolveCheckPerm!: (v: boolean) => void;
    let deferLoadPerms = false;
    let resolveLoadPerms!: (v: ArtifactPermission[]) => void;

    const initialPermissions: ArtifactPermission[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        artifactId: artifact.ID,
        userId: 'user-row-1',
        userName: 'Row One',
        canRead: true,
        canShare: false,
        canEdit: false,
        sharedByUserId: TEST_USER.ID,
        sharedByUserName: 'Amith',
        sharedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];
    const permissionServiceMock = {
      loadPermissions: vi.fn().mockImplementation(async () => {
        if (deferLoadPerms) {
          deferLoadPerms = false;
          return new Promise<ArtifactPermission[]>((r) => {
            resolveLoadPerms = r;
          });
        }
        return initialPermissions;
      }),
      isOwner: vi.fn().mockResolvedValue(true),
      checkPermission: vi.fn().mockImplementation(async () => {
        if (deferCheckPerm) {
          deferCheckPerm = false;
          return new Promise<boolean>((r) => {
            resolveCheckPerm = r;
          });
        }
        return true;
      }),
      validatePermissions: vi.fn().mockReturnValue(true),
      getAvailablePermissions: vi.fn().mockReturnValue(['Read', 'Share', 'Edit']),
      grantPermission: vi.fn().mockResolvedValue({ ID: 'perm-granted-1' }),
      updatePermission: vi.fn().mockResolvedValue(true),
      revokePermission: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
      async <T>(params: { EntityName?: string }): Promise<RunViewResult<T>> => ({
        Success: true,
        Results: (params?.EntityName === 'MJ: Artifact Guest Share Links' ? [...guestLinkRows] : []) as T[],
        RowCount: params?.EntityName === 'MJ: Artifact Guest Share Links' ? guestLinkRows.length : 0,
        TotalRowCount: params?.EntityName === 'MJ: Artifact Guest Share Links' ? guestLinkRows.length : 0,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      }),
    );

    let resolveRevoke!: (v: { Success: boolean }) => void;
    vi.spyOn(RevokeGuestShareLinkOperation.prototype, 'Execute').mockImplementation(
      () =>
        new Promise((r) => {
          resolveRevoke = r;
        }),
    );
    const confirmMock = { ConfirmDelete: vi.fn().mockResolvedValue(true) };

    const f = renderComponentFixture(ArtifactShareModalComponent, {
      inputs: {
        IsOpen: true,
        Artifact: artifact,
        CurrentUser: TEST_USER,
        Provider: mockProvider,
      },
      providers: [
        { provide: ArtifactPermissionService, useValue: permissionServiceMock },
        { provide: MJConfirmService, useValue: confirmMock },
      ],
    });
    await flushMicrotasks();

    // R12-M13 part 1: Start OnAddUser(), then cancel an UNRELATED row edit -> grant MUST still proceed!
    const user1 = { id: 'user-target-1', name: 'Target One', email: 't1@example.com', firstName: 'Target', lastName: 'One' };
    const user2 = { id: 'user-target-2', name: 'Target Two', email: 't2@example.com', firstName: 'Target', lastName: 'Two' };
    f.componentInstance.OnUserSelected(user1);
    deferCheckPerm = true;
    deferLoadPerms = true;
    const addPromise = f.componentInstance.OnAddUser();
    await flushMicrotasks();
    f.componentInstance.OnCancelEdit(f.componentInstance.Permissions[0]);
    resolveCheckPerm(true);
    await flushMicrotasks();
    expect(permissionServiceMock.grantPermission).toHaveBeenCalledTimes(1);

    // R12-M13 part 2: While OnAddUser()'s final reload is in flight, cancel selection and pick user2 ->
    // completing the earlier reload MUST NOT clear user2!
    f.componentInstance.OnClearSelection();
    f.componentInstance.OnUserSelected(user2);
    resolveLoadPerms(initialPermissions);
    await addPromise;
    expect(f.componentInstance.SelectedUser?.id).toBe(user2.id);

    // R12-M14: Start revoking guest link, close and reopen modal (which loads the not-yet-revoked row),
    // then complete server revocation -> reopened modal MUST remove the revoked row and refresh!
    expect(f.componentInstance.GuestLinks).toHaveLength(1);
    const revokePromise = f.componentInstance.RevokeGuestShareLink(f.componentInstance.GuestLinks[0]);
    await flushMicrotasks();

    f.componentRef.setInput('IsOpen', false);
    f.detectChanges();
    f.componentRef.setInput('IsOpen', true);
    f.detectChanges();
    await flushMicrotasks();
    // Pre-revocation reload saw the still-active link:
    expect(f.componentInstance.GuestLinks).toHaveLength(1);

    guestLinkRows = [];
    resolveRevoke({ Success: true });
    await revokePromise;
    await flushMicrotasks();
    expect(f.componentInstance.GuestLinks).toHaveLength(0);

    // R13-M1: Clicking Cancel AFTER grantPermission / updatePermission has already been sent to the
    // server MUST still reload the access list and emit Saved once the write succeeds so committed
    // rights are never hidden from the UI!
    let resolveInFlightGrant!: (v: { ID: string }) => void;
    permissionServiceMock.grantPermission.mockImplementationOnce(
      () =>
        new Promise<{ ID: string }>((r) => {
          resolveInFlightGrant = r;
        }),
    );
    const savedSpy = vi.fn();
    f.componentInstance.Saved.subscribe(savedSpy);
    const loadsBeforeInFlightAdd = permissionServiceMock.loadPermissions.mock.calls.length;
    f.componentInstance.OnUserSelected(user1);
    const inFlightAdd = f.componentInstance.OnAddUser();
    await flushMicrotasks();
    // User cancels AFTER grantPermission was already dispatched, and selects user2:
    f.componentInstance.OnClearSelection();
    f.componentInstance.OnUserSelected(user2);
    resolveInFlightGrant({ ID: 'perm-committed-after-cancel' });
    await inFlightAdd;
    expect(permissionServiceMock.loadPermissions.mock.calls.length).toBeGreaterThan(loadsBeforeInFlightAdd);
    expect(savedSpy).toHaveBeenCalledTimes(1);
    expect(f.componentInstance.SelectedUser?.id).toBe(user2.id);

    let resolveInFlightEdit!: (v: boolean) => void;
    permissionServiceMock.updatePermission.mockImplementationOnce(
      () =>
        new Promise<boolean>((r) => {
          resolveInFlightEdit = r;
        }),
    );
    const loadsBeforeInFlightEdit = permissionServiceMock.loadPermissions.mock.calls.length;
    const inFlightEdit = f.componentInstance.OnSavePermission(f.componentInstance.Permissions[0]);
    await flushMicrotasks();
    f.componentInstance.OnCancelEdit(f.componentInstance.Permissions[0]);
    resolveInFlightEdit(true);
    await inFlightEdit;
    expect(permissionServiceMock.loadPermissions.mock.calls.length).toBeGreaterThan(loadsBeforeInFlightEdit);
    expect(savedSpy).toHaveBeenCalledTimes(2);
  });
});
