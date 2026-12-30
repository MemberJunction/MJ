import { Component, Input, Output, EventEmitter, OnInit, DoCheck, OnDestroy, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { MJWindowComponent, MJButtonDirective, MJEmptyStateComponent, MJConfirmService } from '@memberjunction/ng-ui-components';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { IMetadataProvider, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    ArtifactMetadataEngine,
    CreateGuestShareLinkOperation,
    type CreateGuestShareLinkInput,
    type CreateGuestShareLinkOutput,
    type MJArtifactEntity,
    type MJArtifactGuestShareLinkEntityType,
    RevokeGuestShareLinkOperation,
    type RevokeGuestShareLinkInput,
} from '@memberjunction/core-entities';
import { ArtifactPermissionService, ArtifactPermission, ArtifactPermissionSet } from '../../services/artifact-permission.service';
import { UserPickerComponent, UserSearchResult } from '../shared/user-picker.component';

interface PermissionDisplay extends ArtifactPermission {
    isEditing: boolean;
    editingPermissions: ArtifactPermissionSet;
}

export interface GuestShareLinkRow {
    ID: string;
    ArtifactID: string;
    ArtifactVersionID?: string | null;
    Label?: string | null;
    ShareMode?: string | null;
    ExpiresAt?: string | Date | null;
    RevokedAt?: string | Date | null;
    __mj_CreatedAt?: string | Date | null;
    CreatedShareUrl?: string | null;
}

interface ListGuestLinksGraphQLItem {
    ID: string;
    ArtifactID: string;
    ArtifactVersionID?: string | null;
    Label?: string | null;
    ShareMode?: string | null;
    ExpiresAt?: string | null;
    RevokedAt?: string | null;
    CreatedAt?: string | null;
}

interface ListGuestLinksGraphQLResponse {
    ListArtifactGuestShareLinks?: {
        Success: boolean;
        ErrorMessage?: string | null;
        Links?: ListGuestLinksGraphQLItem[];
    };
}

interface ExecuteGQLProvider {
    ExecuteGQL?: (
        query: string,
        variables: { artifactId: string }
    ) => Promise<ListGuestLinksGraphQLResponse | null | undefined>;
}

/** Canonical `MJ: Artifact Types.ID` for `Video Production` artifacts. */
const VIDEO_PRODUCTION_ARTIFACT_TYPE_ID = '2E23F219-E790-4A77-9C86-CB19C711B71E';

/**
 * Summary of author-captured query/view/artifact data detected in a `Video Production` artifact,
 * surfaced as a warning before sharing so owners verify recipients are entitled to the data.
 */
export interface VideoProductionCapturedDataSummary {
    BindingCount: number;
    HasInlineSnapshot: boolean;
    HasFileSnapshot: boolean;
    HasCapturedSnapshot: boolean;
    AsOf: string | null;
    Sources: string[];
    AffectedVersionNumbers: number[];
    /** True when one or more additional versions could not be parsed/inspected (R11-M10). */
    HasUninspectableVersion?: boolean;
}

export type CapturedDataCheckState = 'idle' | 'loading' | 'clear' | 'captured' | 'unavailable';

interface ParsedVideoDataSpec {
    DataBindings?: unknown;
    DataSnapshot?: unknown;
}

type VideoProductionContentInspectionResult =
    | { Status: 'uninspectable' }
    | { Status: 'clear' }
    | { Status: 'captured'; Summary: VideoProductionCapturedDataSummary };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function inspectVideoProductionVersionContent(
    content: string | null | undefined,
): VideoProductionContentInspectionResult {
    if (typeof content !== 'string') {
        return { Status: 'uninspectable' };
    }
    const trimmed = content.trim();
    if (!trimmed.startsWith('{')) {
        return { Status: 'uninspectable' };
    }
    let parsed: ParsedVideoDataSpec;
    try {
        const raw: unknown = JSON.parse(trimmed);
        if (!isPlainRecord(raw)) {
            return { Status: 'uninspectable' };
        }
        parsed = raw as ParsedVideoDataSpec;
    } catch {
        return { Status: 'uninspectable' };
    }

    // Strict structural validation on recognized data-capture fields (M6):
    // malformed nested shapes (e.g., DataSnapshot.Inline as an array) must be treated as uninspectable
    // rather than silently discarded as 'clear'.
    let bindings: unknown[] = [];
    if (parsed.DataBindings !== undefined && parsed.DataBindings !== null) {
        if (!Array.isArray(parsed.DataBindings) || !parsed.DataBindings.every((item) => isPlainRecord(item))) {
            return { Status: 'uninspectable' };
        }
        bindings = parsed.DataBindings;
    }

    let snapshot: Record<string, unknown> | null = null;
    if (parsed.DataSnapshot !== undefined && parsed.DataSnapshot !== null) {
        if (!isPlainRecord(parsed.DataSnapshot)) {
            return { Status: 'uninspectable' };
        }
        snapshot = parsed.DataSnapshot;
    }

    let hasInlineSnapshot = false;
    let hasFileSnapshot = false;
    let sources: string[] = [];
    let asOf: string | null = null;

    if (snapshot) {
        if (snapshot['Inline'] !== undefined && snapshot['Inline'] !== null) {
            if (!isPlainRecord(snapshot['Inline'])) {
                return { Status: 'uninspectable' };
            }
            hasInlineSnapshot = Object.keys(snapshot['Inline']).length > 0;
        }
        if (snapshot['FileID'] !== undefined && snapshot['FileID'] !== null) {
            if (typeof snapshot['FileID'] !== 'string') {
                return { Status: 'uninspectable' };
            }
            hasFileSnapshot = snapshot['FileID'].trim().length > 0;
        }
        if (snapshot['Sources'] !== undefined && snapshot['Sources'] !== null) {
            if (
                !Array.isArray(snapshot['Sources']) ||
                !snapshot['Sources'].every((entry) => typeof entry === 'string')
            ) {
                return { Status: 'uninspectable' };
            }
            sources = snapshot['Sources']
                .map((s) => s.trim())
                .filter((s) => s.length > 0);
        }
        if (snapshot['AsOf'] !== undefined && snapshot['AsOf'] !== null) {
            if (typeof snapshot['AsOf'] !== 'string') {
                return { Status: 'uninspectable' };
            }
            asOf = snapshot['AsOf'].trim().length > 0 ? snapshot['AsOf'].trim() : null;
        }
    }

    const hasCapturedSnapshot = hasInlineSnapshot || hasFileSnapshot || sources.length > 0;
    if (bindings.length === 0 && !hasCapturedSnapshot) {
        return { Status: 'clear' };
    }

    return {
        Status: 'captured',
        Summary: {
            BindingCount: bindings.length,
            HasInlineSnapshot: hasInlineSnapshot,
            HasFileSnapshot: hasFileSnapshot,
            HasCapturedSnapshot: hasCapturedSnapshot,
            AsOf: asOf,
            Sources: sources,
            AffectedVersionNumbers: [],
        },
    };
}

/**
 * Inspects a `Video Production` artifact version's `Content` JSON and returns a summary when
 * the production embeds author-captured query/view/artifact data; returns `null` otherwise.
 */
export function DetectVideoProductionCapturedData(
    content: string | null | undefined,
): VideoProductionCapturedDataSummary | null {
    const inspection = inspectVideoProductionVersionContent(content);
    return inspection.Status === 'captured' ? inspection.Summary : null;
}

const LIST_ARTIFACT_GUEST_SHARE_LINKS_GQL = `
  query ListArtifactGuestShareLinks($artifactId: String!) {
    ListArtifactGuestShareLinks(artifactId: $artifactId) {
      Success
      ErrorMessage
      Links {
        ID
        ArtifactID
        ArtifactVersionID
        Label
        ShareMode
        ExpiresAt
        RevokedAt
        CreatedAt
      }
    }
  }
`;

@Component({
    selector: 'mj-artifact-share-modal',
    standalone: true,
    imports: [FormsModule, MJWindowComponent, MJButtonDirective, MJEmptyStateComponent, UserPickerComponent],
    template: `
        @if (isOpen && artifact) {
            <mj-window
                [Title]="'Share: ' + artifact.Name"
                [Width]="600"
                [Height]="500"
                [MinWidth]="400"
                [MinHeight]="400"
                [Visible]="true"
                (Close)="onCancel()"
            >
                <div class="share-modal-content">
                    <!-- Author-Captured Data Share Assessment for Video Production artifacts (H6, L2) -->
                    @if (CapturedDataCheckState === 'loading') {
                        <div class="video-data-share-warning" role="status" data-testid="video-production-data-share-loading">
                            <i class="fa-solid fa-spinner fa-spin video-data-share-warning__icon" aria-hidden="true"></i>
                            <div class="video-data-share-warning__body">
                                <div class="video-data-share-warning__title">
                                    Checking Video Production versions for author-captured data&hellip;
                                </div>
                                <p class="video-data-share-warning__desc">
                                    Sharing actions will enable as soon as the version assessment completes.
                                </p>
                            </div>
                        </div>
                    } @else if (CapturedDataCheckState === 'unavailable') {
                        <div class="video-data-share-warning" role="alert" data-testid="video-production-data-share-unavailable">
                            <i class="fa-solid fa-triangle-exclamation video-data-share-warning__icon" aria-hidden="true"></i>
                            <div class="video-data-share-warning__body">
                                <div class="video-data-share-warning__title">
                                    Unable to verify whether this Video Production contains author-captured data
                                </div>
                                <p class="video-data-share-warning__desc">
                                    Version inspection did not complete. Because Video Productions can embed author-captured query values across any saved version, verify recipients are authorized to see the underlying data before sharing.
                                </p>
                            </div>
                        </div>
                    } @else if (CapturedDataCheckState === 'captured' && CapturedDataWarning; as dataWarning) {
                        <div class="video-data-share-warning" role="alert" data-testid="video-production-data-share-warning">
                            <i class="fa-solid fa-triangle-exclamation video-data-share-warning__icon" aria-hidden="true"></i>
                            <div class="video-data-share-warning__body">
                                <div class="video-data-share-warning__title">
                                    @if (dataWarning.HasCapturedSnapshot) {
                                        This Video Production contains author-captured data
                                    } @else {
                                        This Video Production configures data bindings
                                    }
                                </div>
                                <p class="video-data-share-warning__desc">
                                    @if (dataWarning.HasInlineSnapshot) {
                                        Anyone you share this artifact with will be able to view the captured values in the rendered video and Data tab, regardless of their individual database or query permissions. Verify recipients are authorized to see this data before sharing.
                                    } @else if (dataWarning.HasFileSnapshot || dataWarning.HasCapturedSnapshot) {
                                        Anyone you share this artifact with will be able to view the rendered video and linked author-captured data snapshot regardless of their individual database or query permissions. Verify recipients are authorized to see this data before sharing.
                                    } @else {
                                        This production defines data bindings. Verify recipients are authorized to view any data rendered into this video before sharing.
                                    }
                                </p>
                                @if (dataWarning.HasUninspectableVersion) {
                                    <p class="video-data-share-warning__desc" data-testid="video-production-data-share-partial-uninspectable">
                                        Additionally, one or more saved versions could not be inspected and may contain additional author-captured data.
                                    </p>
                                }
                                @if (dataWarning.Sources.length > 0 || dataWarning.AsOf || dataWarning.AffectedVersionNumbers.length > 0) {
                                    <div class="video-data-share-warning__meta">
                                        @if (dataWarning.AffectedVersionNumbers.length > 0) {
                                            <span>Versions: {{ dataWarning.AffectedVersionNumbers.map(v => 'v' + v).join(', ') }}</span>
                                        }
                                        @if (dataWarning.Sources.length > 0) {
                                            <span>Sources: {{ dataWarning.Sources.join(', ') }}</span>
                                        }
                                        @if (dataWarning.AsOf) {
                                            <span>Captured: {{ FormatGuestTimestamp(dataWarning.AsOf) }}</span>
                                        }
                                    </div>
                                }
                            </div>
                        </div>
                    }

                    <!-- Add User Section -->
                    @if (canModifyPermissions) {
                        <div class="add-user-section" data-testid="artifact-share-add-section">
                            <h3 class="section-title">
                                <i class="fa-solid fa-user-plus"></i>
                                Share with User
                            </h3>

                            <mj-user-picker
                                [currentUser]="currentUser"
                                [excludeUserIds]="getExcludedUserIds()"
                                [Provider]="ProviderToUse"
                                (userSelected)="onUserSelected($event)"
                            ></mj-user-picker>

                            @if (selectedUser) {
                                <div class="permissions-form">
                                    <div class="selected-user-info">
                                        <div class="user-avatar">
                                            <i class="fa-solid fa-user"></i>
                                        </div>
                                        <div class="user-details">
                                            <div class="user-name">{{ selectedUser.name }}</div>
                                            <div class="user-email">{{ selectedUser.email }}</div>
                                        </div>
                                    </div>

                                    <div class="permissions-grid">
                                        <label class="permission-checkbox disabled">
                                            <input type="checkbox" [checked]="true" disabled>
                                            <span class="permission-label">
                                                <i class="fa-solid fa-eye"></i>
                                                Read
                                            </span>
                                            <span class="permission-desc">View artifact content</span>
                                        </label>

                                        @if (availablePermissions.includes('Share')) {
                                            <label class="permission-checkbox">
                                                <input type="checkbox" [(ngModel)]="newPermissions.canShare">
                                                <span class="permission-label">
                                                    <i class="fa-solid fa-share-nodes"></i>
                                                    Share
                                                </span>
                                                <span class="permission-desc">Share with others</span>
                                            </label>
                                        }

                                        @if (availablePermissions.includes('Edit')) {
                                            <label class="permission-checkbox">
                                                <input type="checkbox" [(ngModel)]="newPermissions.canEdit">
                                                <span class="permission-label">
                                                    <i class="fa-solid fa-pen-to-square"></i>
                                                    Edit
                                                </span>
                                                <span class="permission-desc">Edit and delete artifact</span>
                                            </label>
                                        }
                                    </div>

                                    <div class="form-actions">
                                        <button mjButton variant="primary" (click)="onAddUser()" [disabled]="!selectedUser || IsShareMutationDisabled">
                                            <i class="fa-solid fa-plus"></i>
                                            Add User
                                        </button>
                                        <button mjButton (click)="onClearSelection()">
                                            Cancel
                                        </button>
                                    </div>
                                </div>
                            }
                        </div>
                    } @else {
                        <div class="owner-only-notice" data-testid="artifact-share-readonly-notice">
                            <i class="fa-solid fa-lock"></i>
                            <span>You have view-only sharing visibility. Only users with Share permission or ownership can add or revoke access.</span>
                        </div>
                    }

                    <!-- Current Permissions Section -->
                    <div class="permissions-list-section">
                        <h3 class="section-title">
                            <i class="fa-solid fa-users"></i>
                            Shared With ({{ permissions.length }})
                        </h3>

                        @if (permissions.length === 0) {
                            <mj-empty-state
                                Icon="fa-solid fa-user-slash"
                                Title="Not shared with anyone yet"
                                Size="compact" />
                        } @else {
                            <div class="permissions-list">
                                @for (permission of permissions; track permission.id) {
                                    <div class="permission-item">
                                        <div class="user-avatar">
                                            <i class="fa-solid fa-user"></i>
                                        </div>
                                        <div class="permission-details">
                                            <div class="permission-user">
                                                <span class="user-name">{{ permission.userName }}</span>
                                                @if (permission.sharedByUserName) {
                                                    <span class="shared-by">shared by {{ permission.sharedByUserName }}</span>
                                                }
                                            </div>

                                            @if (!permission.isEditing) {
                                                <div class="permission-badges">
                                                    <span class="permission-badge">
                                                        <i class="fa-solid fa-eye"></i> Read
                                                    </span>
                                                    @if (permission.canShare) {
                                                        <span class="permission-badge">
                                                            <i class="fa-solid fa-share-nodes"></i> Share
                                                        </span>
                                                    }
                                                    @if (permission.canEdit) {
                                                        <span class="permission-badge">
                                                            <i class="fa-solid fa-pen-to-square"></i> Edit
                                                        </span>
                                                    }
                                                </div>
                                            } @else {
                                                <div class="permissions-edit-grid">
                                                    <label class="permission-checkbox-small disabled">
                                                        <input type="checkbox" [checked]="true" disabled>
                                                        <span>Read</span>
                                                    </label>
                                                    @if (availablePermissions.includes('Share')) {
                                                        <label class="permission-checkbox-small">
                                                            <input type="checkbox" [(ngModel)]="permission.editingPermissions.canShare">
                                                            <span>Share</span>
                                                        </label>
                                                    }
                                                    @if (availablePermissions.includes('Edit')) {
                                                        <label class="permission-checkbox-small">
                                                            <input type="checkbox" [(ngModel)]="permission.editingPermissions.canEdit">
                                                            <span>Edit</span>
                                                        </label>
                                                    }
                                                </div>
                                            }
                                        </div>

                                        @if (canModifyPermissions) {
                                            <div class="permission-actions">
                                                @if (!permission.isEditing) {
                                                    <button mjButton variant="flat" size="sm" [disabled]="IsShareMutationDisabled" (click)="onEditPermission(permission)" title="Edit">
                                                        <i class="fa-solid fa-pen"></i>
                                                    </button>
                                                    <button mjButton variant="danger" size="sm" [disabled]="IsShareMutationDisabled" (click)="onRevokePermission(permission)" title="Remove">
                                                        <i class="fa-solid fa-xmark"></i>
                                                    </button>
                                                } @else {
                                                    <button mjButton variant="success" size="sm" [disabled]="IsShareMutationDisabled" (click)="onSavePermission(permission)" title="Save">
                                                        <i class="fa-solid fa-check"></i>
                                                    </button>
                                                    <button mjButton variant="flat" size="sm" (click)="onCancelEdit(permission)" title="Cancel">
                                                        <i class="fa-solid fa-xmark"></i>
                                                    </button>
                                                }
                                            </div>
                                        }
                                    </div>
                                }
                            </div>
                        }
                    </div>

                    @if (CanModifyPermissions) {
                        @if (IsGuestShareDisabled) {
                            <div class="owner-only-notice" data-testid="guest-share-disabled-notice">
                                <i class="fa-solid fa-shield-halved"></i>
                                <span>External guest links are disabled for Diagrams and Workflows. Share internally with MemberJunction users above.</span>
                            </div>
                        } @else {
                        <!-- External Guest Share Links Section (NW-1) -->
                        <div class="guest-links-section">
                            <h3 class="section-title">
                                <i class="fa-solid fa-link"></i>
                                External Guest Share Links ({{ GuestLinks.length }})
                            </h3>
                            @if (IsVideoProductionArtifact) {
                                <p class="guest-links-hint" data-testid="guest-links-unsupported-notice">
                                    External guest share links are not yet supported for Video Production artifacts. Share directly with MemberJunction users above.
                                </p>
                            } @else {
                            <p class="guest-links-hint">
                                Create a read-only frozen snapshot link for external guests without MemberJunction accounts.
                            </p>

                            <div class="guest-link-create-row">
                                <input
                                    type="text"
                                    class="guest-label-input"
                                    [(ngModel)]="GuestLinkLabel"
                                    placeholder="Optional label (e.g. Board Review)"
                                    maxlength="120"
                                    data-testid="guest-link-label-input"
                                />
                                <select
                                    class="guest-expiry-select"
                                    [(ngModel)]="GuestLinkExpiryHours"
                                    aria-label="Link expiration"
                                    data-testid="guest-link-expiry-select"
                                >
                                    <option [ngValue]="24">Expires in 24 hours</option>
                                    <option [ngValue]="72">Expires in 3 days</option>
                                    <option [ngValue]="168">Expires in 7 days</option>
                                    <option [ngValue]="720">Expires in 30 days</option>
                                </select>
                                <button
                                    mjButton
                                    variant="primary"
                                    size="sm"
                                    [disabled]="IsCreatingGuestLink || IsShareMutationDisabled"
                                    (click)="CreateGuestShareLink()"
                                    data-testid="create-guest-link-btn"
                                >
                                    @if (IsCreatingGuestLink) {
                                        <i class="fa-solid fa-spinner fa-spin"></i>
                                        Creating...
                                    } @else {
                                        <i class="fa-solid fa-plus"></i>
                                        Create Guest Link
                                    }
                                </button>
                            </div>

                            @if (NewlyCreatedGuestLinkUrl) {
                                <div class="guest-link-created-banner" data-testid="guest-link-created-banner">
                                    <div class="guest-link-created-text">
                                        <span class="guest-link-created-title">New guest link ready (copy now — token is shown once)</span>
                                        <code class="guest-link-url">{{ NewlyCreatedGuestLinkUrl }}</code>
                                    </div>
                                    <button
                                        mjButton
                                        variant="secondary"
                                        size="sm"
                                        (click)="CopyGuestShareUrl(NewlyCreatedGuestLinkUrl)"
                                        data-testid="copy-new-guest-link-btn"
                                    >
                                        <i class="fa-solid fa-copy"></i>
                                        Copy Link
                                    </button>
                                </div>
                            }

                            @if (GuestLinksError) {
                                <div class="guest-links-error" role="alert">{{ GuestLinksError }}</div>
                            }

                            @if (IsLoadingGuestLinks) {
                                <div class="guest-links-loading">
                                    <i class="fa-solid fa-spinner fa-spin"></i>
                                    Loading active guest links...
                                </div>
                            } @else if (GuestLinks.length === 0) {
                                <div class="guest-links-empty">No active external guest links.</div>
                            } @else {
                                <div class="guest-links-list" data-testid="guest-links-list">
                                    @for (link of GuestLinks; track link.ID) {
                                        <div class="guest-link-item" [attr.data-testid]="'guest-link-row-' + link.ID">
                                            <div class="guest-link-meta">
                                                <div class="guest-link-name-row">
                                                    <span class="guest-link-label">{{ link.Label || 'External guest link' }}</span>
                                                    <span class="permission-badge">
                                                        <i class="fa-solid fa-snowflake"></i>
                                                        {{ link.ShareMode || 'Frozen' }}
                                                    </span>
                                                </div>
                                                <div class="guest-link-sub">
                                                    @if (link.ExpiresAt) {
                                                        <span>Expires {{ FormatGuestTimestamp(link.ExpiresAt) }}</span>
                                                    } @else {
                                                        <span>No expiration</span>
                                                    }
                                                </div>
                                            </div>
                                            <div class="guest-link-actions">
                                                @if (link.CreatedShareUrl) {
                                                    <button
                                                        mjButton
                                                        variant="flat"
                                                        size="sm"
                                                        (click)="CopyGuestShareUrl(link.CreatedShareUrl)"
                                                        title="Copy guest share link"
                                                        [attr.data-testid]="'copy-guest-link-' + link.ID"
                                                    >
                                                        <i class="fa-solid fa-copy"></i>
                                                    </button>
                                                }
                                                <button
                                                    mjButton
                                                    variant="danger"
                                                    size="sm"
                                                    [disabled]="IsGuestLinkRevoking(link.ID)"
                                                    (click)="RevokeGuestShareLink(link)"
                                                    title="Revoke guest link"
                                                    [attr.data-testid]="'revoke-guest-link-' + link.ID"
                                                >
                                                    <i class="fa-solid fa-ban"></i>
                                                </button>
                                            </div>
                                        </div>
                                    }
                                </div>
                            }
                            }
                        </div>
                        }
                    }
                </div>

                <div class="modal-actions">
                    <button mjButton (click)="onCancel()">Close</button>
                </div>
            </mj-window>
        }
    `,
    styleUrls: ['./artifact-share-modal.component.css']
})
export class ArtifactShareModalComponent implements OnInit, DoCheck, OnDestroy {
    private _isOpen = false;
    private _artifact: MJArtifactEntity | null = null;
    private _provider: IMetadataProvider | null = null;
    private _currentUser!: UserInfo;
    private isInitialized = false;
    private isDestroyed = false;
    private guestLinksLoadToken = 0;
    private modalLoadToken = 0;
    // R12-M13: Track mutation cancellation independently per operation kind/row so cancelling
    // an unrelated row edit never cancels an active grant (and vice versa), and late reloads
    // from a cancelled add never clear a newly selected user.
    private activeAddMutationToken = 0;
    private readonly activeEditMutationTokens = new Map<string, number>();
    private readonly activeRevokeMutationTokens = new Map<string, number>();
    private readonly activeMutationKeys = new Set<string>();
    private activeGuestCreateToken = 0;
    private activeGuestRevokeToken = 0;
    private lastModalContextScope: string | null = null;
    private _newlyCreatedGuestLinkUrl: string | null = null;
    private newlyCreatedGuestLinkScope: string | null = null;
    private readonly sessionCreatedUrls = new Map<string, string>();
    private readonly providerIds = new WeakMap<object, number>();
    private nextProviderId = 1;

    @Input()
    public set Provider(value: IMetadataProvider | null) {
        const changed = this._provider !== value;
        this._provider = value;
        if (changed) {
            this.sessionCreatedUrls.clear();
            this.resetArtifactScopedState(Boolean(this._artifact));
            if (this.isInitialized && this._artifact && this._isOpen) {
                this.scheduleCoalescedReload();
            }
        }
    }
    public get Provider(): IMetadataProvider | null {
        return this._provider;
    }

    public get ProviderToUse(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }

    @Input()
    public set IsOpen(value: boolean) {
        const wasOpen = this._isOpen;
        this._isOpen = Boolean(value);
        if (wasOpen && !this._isOpen) {
            // Invalidate any in-flight modal loads or pending mutations when closed and release
            // mutation locks so reopening the same artifact is never stuck disabled (H4, R5-M1, R6-M1).
            this.modalLoadToken++;
            this.invalidateAllPermissionMutations();
            this.activeGuestCreateToken++;
            this.activeGuestRevokeToken++;
            this.IsLoadingPermissions = false;
            this.IsCreatingGuestLink = false;
            this.RevokingGuestLinkId = null;
        }
        if (this.isInitialized && this._isOpen && !wasOpen && this._artifact) {
            this.scheduleCoalescedReload();
        }
    }
    public get IsOpen(): boolean {
        return this._isOpen;
    }

    /** @deprecated Use {@link IsOpen}. */
    @Input() set isOpen(value: boolean) {
        this.IsOpen = value;
    }
    /** @deprecated Use {@link IsOpen}. */
    get isOpen(): boolean {
        return this.IsOpen;
    }

    @Input()
    public set Artifact(value: MJArtifactEntity | null) {
        const prevId = this._artifact?.ID ?? null;
        const nextId = value?.ID ?? null;
        const changed = !UUIDsEqual(prevId, nextId);
        this._artifact = value;
        if (changed) {
            // Synchronously clear all previous-artifact state so stale rows/buttons can never fire on transition (H5).
            this.resetArtifactScopedState(Boolean(value));
        }
        if (this.isInitialized && this._artifact && (this._isOpen || changed)) {
            this.scheduleCoalescedReload();
        }
    }
    public get Artifact(): MJArtifactEntity | null {
        return this._artifact;
    }

    /** @deprecated Use {@link Artifact}. */
    @Input() set artifact(value: MJArtifactEntity | null) {
        this.Artifact = value;
    }
    /** @deprecated Use {@link Artifact}. */
    get artifact(): MJArtifactEntity | null {
        return this.Artifact;
    }

    @Input()
    public set CurrentUser(value: UserInfo) {
        const prevId = this._currentUser?.ID ?? null;
        const nextId = value?.ID ?? null;
        const changed = !UUIDsEqual(prevId, nextId) && (prevId !== null || nextId !== null);
        this._currentUser = value;
        if (changed) {
            this.sessionCreatedUrls.clear();
            this.resetArtifactScopedState(Boolean(this._artifact));
            if (this.isInitialized && this._artifact && this._isOpen) {
                this.scheduleCoalescedReload();
            }
        }
    }
    public get CurrentUser(): UserInfo {
        return this._currentUser;
    }

    /** @deprecated Use {@link CurrentUser}. */
    @Input() set currentUser(value: UserInfo) {
        this.CurrentUser = value;
    }
    /** @deprecated Use {@link CurrentUser}. */
    get currentUser(): UserInfo {
        return this.CurrentUser;
    }

    @Output() Saved = new EventEmitter<void>();

    /**
     * @deprecated Use {@link Saved}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (saved) keeps working. Must stay AFTER Saved: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() saved = this.Saved;
    @Output() cancelled = new EventEmitter<void>();

    Permissions: PermissionDisplay[] = [];

    /** @deprecated Use {@link Permissions}. */
    get permissions(): PermissionDisplay[] {
        return this.Permissions;
    }
    /** @deprecated Use {@link Permissions}. */
    set permissions(value: PermissionDisplay[]) {
        this.Permissions = value;
    }
    SelectedUser: UserSearchResult | null = null;

    /** @deprecated Use {@link SelectedUser}. */
    get selectedUser(): UserSearchResult | null {
        return this.SelectedUser;
    }
    /** @deprecated Use {@link SelectedUser}. */
    set selectedUser(value: UserSearchResult | null) {
        this.SelectedUser = value;
    }
    AvailablePermissions: string[] = [];

    /** @deprecated Use {@link AvailablePermissions}. */
    get availablePermissions(): string[] {
        return this.AvailablePermissions;
    }
    /** @deprecated Use {@link AvailablePermissions}. */
    set availablePermissions(value: string[]) {
        this.AvailablePermissions = value;
    }
    CanModifyPermissions: boolean = false;

    /** @deprecated Use {@link CanModifyPermissions}. */
    get canModifyPermissions(): boolean {
        return this.CanModifyPermissions;
    }
    /** @deprecated Use {@link CanModifyPermissions}. */
    set canModifyPermissions(value: boolean) {
        this.CanModifyPermissions = value;
    }

    NewPermissions: ArtifactPermissionSet = {
        canRead: true,
        canShare: false,
        canEdit: false
    };

    /** @deprecated Use {@link NewPermissions}. */
    get newPermissions(): ArtifactPermissionSet {
        return this.NewPermissions;
    }
    /** @deprecated Use {@link NewPermissions}. */
    set newPermissions(value: ArtifactPermissionSet) {
        this.NewPermissions = value;
    }

    GuestLinkLabel = '';
    GuestLinkExpiryHours = 168;
    IsCreatingGuestLink = false;
    IsLoadingPermissions = false;
    IsMutatingPermissions = false;
    IsLoadingGuestLinks = false;
    GuestLinks: GuestShareLinkRow[] = [];
    public get NewlyCreatedGuestLinkUrl(): string | null {
        if (!this._newlyCreatedGuestLinkUrl) {
            return null;
        }
        if (this.newlyCreatedGuestLinkScope !== this.getContextScope()) {
            // Principal changed in-place: never surface another principal's one-time guest URL (R5-H3).
            return null;
        }
        return this._newlyCreatedGuestLinkUrl;
    }
    public set NewlyCreatedGuestLinkUrl(value: string | null) {
        this._newlyCreatedGuestLinkUrl = value;
        this.newlyCreatedGuestLinkScope = value ? this.getContextScope() : null;
    }
    GuestLinksError: string | null = null;
    RevokingGuestLinkId: string | null = null;
    CapturedDataWarning: VideoProductionCapturedDataSummary | null = null;
    CapturedDataCheckState: CapturedDataCheckState = 'idle';

    public get IsVideoProductionArtifact(): boolean {
        return Boolean(this.Artifact && this.isVideoProductionArtifact(this.Artifact));
    }

    public get IsCapturedDataCheckPending(): boolean {
        return this.IsVideoProductionArtifact && this.CapturedDataCheckState === 'loading';
    }

    public get IsShareMutationDisabled(): boolean {
        return this.IsLoadingPermissions || this.IsMutatingPermissions || this.IsCapturedDataCheckPending;
    }

    constructor(
        private permissionService: ArtifactPermissionService,
        private cdr: ChangeDetectorRef,
        private confirmService: MJConfirmService
    ) {}

    async ngOnInit(): Promise<void> {
        this.isInitialized = true;
        if (this.Artifact) {
            await this.reloadModalData();
        }
    }

    /** Diagrams and Workflows are internal-share only; external guest links are closed (§2.2, §5.1). */
    public get IsGuestShareDisabled(): boolean {
        if (!this.Artifact) return false;
        const types = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
        const matchedType = this.Artifact.TypeID
            ? types.find((t) => UUIDsEqual(t.ID, this.Artifact!.TypeID))
            : undefined;
        const typeName = (matchedType?.Name ?? this.Artifact.Type ?? '').trim().toLowerCase();
        const driverClass = (matchedType?.DriverClass ?? '').trim();
        return (
            typeName === 'diagram' ||
            typeName === 'workflow' ||
            driverClass === 'DiagramArtifactViewerPlugin' ||
            driverClass === 'WorkflowArtifactViewerPlugin'
        );
    }

    ngOnDestroy(): void {
        this.isDestroyed = true;
        this.modalLoadToken++;
        this.guestLinksLoadToken++;
        this.invalidateAllPermissionMutations();
        this.activeGuestCreateToken++;
        this.activeGuestRevokeToken++;
        this.sessionCreatedUrls.clear();
    }

    /**
     * Detects in-place `Provider.CurrentUser` mutations while the modal remains open (which bypass
     * `@Input()` setters) so materialized guest rows, banners, and permissions are purged immediately
     * and reloaded for the new principal (R7-H2).
     */
    ngDoCheck(): void {
        if (this.isDestroyed || !this.isInitialized || !this._isOpen || !this._artifact) {
            return;
        }
        const currentScope = this.getContextScope();
        if (this.lastModalContextScope !== null && this.lastModalContextScope !== currentScope) {
            this.sessionCreatedUrls.clear();
            this.resetArtifactScopedState(true);
            void this.reloadModalData();
        }
    }

    private invalidateAllPermissionMutations(): void {
        this.activeAddMutationToken++;
        for (const [key, tok] of this.activeEditMutationTokens.entries()) {
            this.activeEditMutationTokens.set(key, tok + 1);
        }
        for (const [key, tok] of this.activeRevokeMutationTokens.entries()) {
            this.activeRevokeMutationTokens.set(key, tok + 1);
        }
        this.activeMutationKeys.clear();
        this.IsMutatingPermissions = false;
    }

    private removeActiveMutationKeysWithPrefix(prefix: string): void {
        for (const key of Array.from(this.activeMutationKeys)) {
            if (key.startsWith(prefix)) {
                this.activeMutationKeys.delete(key);
            }
        }
        this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
    }

    private resetArtifactScopedState(hasTargetArtifact: boolean): void {
        this.modalLoadToken++;
        this.guestLinksLoadToken++;
        this.invalidateAllPermissionMutations();
        this.activeGuestCreateToken++;
        this.activeGuestRevokeToken++;
        this.Permissions = [];
        this.CanModifyPermissions = false;
        this.AvailablePermissions = [];
        this.SelectedUser = null;
        this.NewPermissions = {
            canRead: true,
            canShare: false,
            canEdit: false,
        };
        this.GuestLinks = [];
        this._newlyCreatedGuestLinkUrl = null;
        this.newlyCreatedGuestLinkScope = null;
        this.GuestLinkLabel = '';
        this.GuestLinkExpiryHours = 168;
        this.GuestLinksError = null;
        this.IsLoadingGuestLinks = false;
        this.IsCreatingGuestLink = false;
        this.RevokingGuestLinkId = null;
        this.CapturedDataWarning = null;
        this.CapturedDataCheckState = 'idle';
        this.IsMutatingPermissions = false;
        this.IsLoadingPermissions = hasTargetArtifact;
        this.cdr.markForCheck();
    }

    private getSessionGuestUrlKey(contextScope: string, linkId: string): string {
        return `${contextScope}:${linkId.trim().toLowerCase()}`;
    }

    private getProviderIdentity(provider: IMetadataProvider): number {
        let id = this.providerIds.get(provider);
        if (id === undefined) {
            id = this.nextProviderId++;
            this.providerIds.set(provider, id);
        }
        return id;
    }

    private getEffectiveUser(provider: IMetadataProvider = this.ProviderToUse): UserInfo {
        const providerUser = (provider as { CurrentUser?: UserInfo | null }).CurrentUser;
        if (providerUser && typeof providerUser.ID === 'string' && providerUser.ID.trim().length > 0) {
            return providerUser;
        }
        return this._currentUser;
    }

    private getContextScope(
        provider: IMetadataProvider = this.ProviderToUse,
        currentUser: UserInfo | undefined = this._currentUser,
    ): string {
        const providerId = this.getProviderIdentity(provider);
        const providerUser = (provider as { CurrentUser?: { ID?: string | null; TenantContext?: { TenantID?: string | null } | null } }).CurrentUser;
        const providerUserId = typeof providerUser?.ID === 'string' ? providerUser.ID.trim().toLowerCase() : '';
        const providerTenantId =
            typeof providerUser?.TenantContext?.TenantID === 'string'
                ? providerUser.TenantContext.TenantID.trim().toLowerCase()
                : '';
        const explicitUserId = typeof currentUser?.ID === 'string' ? currentUser.ID.trim().toLowerCase() : '';
        const explicitTenantId =
            typeof currentUser?.TenantContext?.TenantID === 'string'
                ? currentUser.TenantContext.TenantID.trim().toLowerCase()
                : '';
        // R11-H10: Include TenantID alongside provider + user ID so switching tenants invalidates scope cleanly.
        return `${providerId}|${providerUserId}|${providerTenantId}|${explicitUserId}|${explicitTenantId}`;
    }

    private coalescedReloadQueued = false;

    /**
     * Coalesces synchronous `@Input()` updates (e.g., `[Artifact]` bound before `[Provider]`) into
     * one microtask reload so requests never dispatch through a stale provider (R11-M11).
     */
    private scheduleCoalescedReload(): void {
        if (this.isDestroyed || !this.isInitialized || this.coalescedReloadQueued) {
            return;
        }
        this.coalescedReloadQueued = true;
        queueMicrotask(() => {
            this.coalescedReloadQueued = false;
            if (this.isDestroyed || !this.isInitialized || !this._artifact) {
                return;
            }
            void this.reloadModalData();
        });
    }

    private isCurrentLoad(token: number, artifactId: string, contextScope: string): boolean {
        return (
            !this.isDestroyed &&
            token === this.modalLoadToken &&
            UUIDsEqual(this.Artifact?.ID, artifactId) &&
            this.getContextScope() === contextScope
        );
    }

    private isActiveMutationContext(
        token: number,
        artifactId: string,
        provider: IMetadataProvider,
        contextScope: string,
        isOperationStillActive?: () => boolean,
    ): boolean {
        return (
            this.IsOpen &&
            this.isCurrentLoad(token, artifactId, contextScope) &&
            this.ProviderToUse === provider &&
            (isOperationStillActive === undefined || isOperationStillActive()) &&
            !this.IsCapturedDataCheckPending &&
            !this.IsLoadingPermissions
        );
    }

    private async reloadModalData(): Promise<void> {
        const artifact = this.Artifact;
        if (this.isDestroyed || !artifact) return;
        const token = ++this.modalLoadToken;
        const provider = this.ProviderToUse;
        const currentUser = this.getEffectiveUser(provider);
        const contextScope = this.getContextScope(provider, this._currentUser);
        if (this.lastModalContextScope !== null && this.lastModalContextScope !== contextScope) {
            // Effective principal/provider changed in-place (including while closed): synchronously
            // purge cached one-time URLs, banner, guest rows, permissions, and draft form fields
            // BEFORE async permission reload completes (R5-H3, R6-H2, R9-M12).
            this.sessionCreatedUrls.clear();
            this.resetArtifactScopedState(true);
            // resetArtifactScopedState incremented modalLoadToken; align local token to it.
            this.lastModalContextScope = contextScope;
            return this.reloadModalData();
        }
        this.lastModalContextScope = contextScope;
        this.IsLoadingPermissions = true;
        this.cdr.markForCheck();

        try {
            await Promise.all([
                this.loadPermissions(token, artifact, provider, currentUser, contextScope, false),
                this.updateAvailablePermissions(token, artifact, provider, currentUser, contextScope),
                this.loadVideoProductionDataWarning(token, artifact, provider, currentUser, contextScope),
            ]);
        } finally {
            if (this.isCurrentLoad(token, artifact.ID, contextScope)) {
                this.IsLoadingPermissions = false;
                this.cdr.detectChanges();
            }
        }
        if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
            return;
        }
        if (this.CanModifyPermissions && !this.IsGuestShareDisabled && !this.isVideoProductionArtifact(artifact)) {
            await this.LoadGuestShareLinks(token, contextScope, provider);
        } else {
            this.GuestLinks = [];
            this.cdr.detectChanges();
        }
    }

    private isVideoProductionArtifact(artifact: MJArtifactEntity): boolean {
        const typeName = artifact.Type?.trim().toLowerCase() ?? '';
        if (typeName === 'video production') {
            return true;
        }
        return Boolean(artifact.TypeID && UUIDsEqual(artifact.TypeID, VIDEO_PRODUCTION_ARTIFACT_TYPE_ID));
    }

    private async loadVideoProductionDataWarning(
        token: number,
        artifact: MJArtifactEntity,
        provider = this.ProviderToUse,
        currentUser = this.getEffectiveUser(provider),
        contextScope = this.getContextScope(provider, this._currentUser),
    ): Promise<void> {
        if (!this.isVideoProductionArtifact(artifact)) {
            this.CapturedDataWarning = null;
            this.CapturedDataCheckState = 'idle';
            return;
        }
        this.CapturedDataCheckState = 'loading';
        this.CapturedDataWarning = null;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(provider);
            // Inspect ALL versions covered by the artifact share (H6): earlier versions can contain captured data.
            const res = await rv.RunView<{ VersionNumber?: number | null; Content?: string | null }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID = '${EscapeSQLString(artifact.ID)}'`,
                    OrderBy: 'VersionNumber DESC',
                    Fields: ['VersionNumber', 'Content'],
                    IgnoreMaxRows: true,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
                return;
            }
            if (!res?.Success || !Array.isArray(res.Results)) {
                this.CapturedDataWarning = null;
                this.CapturedDataCheckState = 'unavailable';
                return;
            }
            const { Summary: aggregated, HasUninspectableVersion: hasUninspectable } =
                this.aggregateCapturedDataAcrossVersions(res.Results);
            if (aggregated) {
                // R11-M10: Preserve uncertainty when malformed versions coexist with captured-data versions.
                this.CapturedDataWarning = {
                    ...aggregated,
                    HasUninspectableVersion: hasUninspectable,
                };
                this.CapturedDataCheckState = 'captured';
            } else if (hasUninspectable) {
                // Fail conservative: null, non-JSON, or malformed historical versions cannot be proven clear (M6).
                this.CapturedDataWarning = null;
                this.CapturedDataCheckState = 'unavailable';
            } else {
                this.CapturedDataWarning = null;
                this.CapturedDataCheckState = 'clear';
            }
        } catch {
            if (this.isCurrentLoad(token, artifact.ID, contextScope)) {
                this.CapturedDataWarning = null;
                this.CapturedDataCheckState = 'unavailable';
            }
        } finally {
            if (this.isCurrentLoad(token, artifact.ID, contextScope)) {
                this.cdr.detectChanges();
            }
        }
    }

    private aggregateCapturedDataAcrossVersions(
        rows: ReadonlyArray<{ VersionNumber?: number | null; Content?: string | null }>,
    ): { Summary: VideoProductionCapturedDataSummary | null; HasUninspectableVersion: boolean } {
        let totalBindings = 0;
        let hasInlineSnapshot = false;
        let hasFileSnapshot = false;
        let hasCapturedSnapshot = false;
        let hasUninspectableVersion = false;
        let latestAsOf: string | null = null;
        const sourceSet = new Set<string>();
        const affectedVersions: number[] = [];

        for (const row of rows) {
            const inspected = inspectVideoProductionVersionContent(row?.Content);
            if (inspected.Status === 'uninspectable') {
                hasUninspectableVersion = true;
                continue;
            }
            if (inspected.Status === 'clear') {
                continue;
            }
            const detected = inspected.Summary;
            totalBindings = Math.max(totalBindings, detected.BindingCount);
            hasInlineSnapshot = hasInlineSnapshot || detected.HasInlineSnapshot;
            hasFileSnapshot = hasFileSnapshot || detected.HasFileSnapshot;
            hasCapturedSnapshot = hasCapturedSnapshot || detected.HasCapturedSnapshot;
            if (!latestAsOf && detected.AsOf) {
                latestAsOf = detected.AsOf;
            }
            for (const src of detected.Sources) {
                sourceSet.add(src);
            }
            if (typeof row.VersionNumber === 'number' && Number.isFinite(row.VersionNumber)) {
                affectedVersions.push(row.VersionNumber);
            }
        }

        if (totalBindings === 0 && !hasCapturedSnapshot) {
            return { Summary: null, HasUninspectableVersion: hasUninspectableVersion };
        }
        return {
            Summary: {
                BindingCount: totalBindings,
                HasInlineSnapshot: hasInlineSnapshot,
                HasFileSnapshot: hasFileSnapshot,
                HasCapturedSnapshot: hasCapturedSnapshot,
                AsOf: latestAsOf,
                Sources: Array.from(sourceSet),
                AffectedVersionNumbers: affectedVersions,
            },
            HasUninspectableVersion: hasUninspectableVersion,
        };
    }

    /**
     * Re-checks captured-data status across all versions of a Video Production artifact right before
     * a share grant/update so versions added while the modal remained open cannot slip past the
     * user's warning banner unreviewed (R10-M13).
     *
     * Returns `true` if the mutation may proceed, or `false` if context became stale or the warning
     * newly escalated (in which case the banner is updated and the user must confirm again).
     */
    private async verifyCapturedDataBeforeShareMutation(
        token: number,
        artifact: MJArtifactEntity,
        provider: IMetadataProvider,
        currentUser: UserInfo,
        contextScope: string,
        isOperationStillActive: () => boolean,
    ): Promise<boolean> {
        if (!this.isVideoProductionArtifact(artifact)) {
            return true;
        }
        const prevState = this.CapturedDataCheckState;
        const prevSignature = JSON.stringify(this.CapturedDataWarning ?? null);

        let nextState: CapturedDataCheckState = 'unavailable';
        let nextWarning: VideoProductionCapturedDataSummary | null = null;
        try {
            const rv = RunView.FromMetadataProvider(provider);
            // R11-H11: BypassCache: true bypasses ProviderBase's 5s dedup linger cache so newly
            // created versions are always inspected before granting/updating share permissions.
            const res = await rv.RunView<{ VersionNumber?: number | null; Content?: string | null }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID = '${EscapeSQLString(artifact.ID)}'`,
                    OrderBy: 'VersionNumber DESC',
                    Fields: ['VersionNumber', 'Content'],
                    IgnoreMaxRows: true,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                currentUser,
            );
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isOperationStillActive)) {
                return false;
            }
            if (res?.Success && Array.isArray(res.Results)) {
                const { Summary: aggregated, HasUninspectableVersion: hasUninspectable } =
                    this.aggregateCapturedDataAcrossVersions(res.Results);
                if (aggregated) {
                    // R11-M10: Carry HasUninspectableVersion on the summary so newly added malformed
                    // versions change the warning signature and require re-confirmation.
                    nextWarning = {
                        ...aggregated,
                        HasUninspectableVersion: hasUninspectable,
                    };
                    nextState = 'captured';
                } else if (hasUninspectable) {
                    nextWarning = null;
                    nextState = 'unavailable';
                } else {
                    nextWarning = null;
                    nextState = 'clear';
                }
            }
        } catch {
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isOperationStillActive)) {
                return false;
            }
            nextWarning = null;
            nextState = 'unavailable';
        }

        const nextSignature = JSON.stringify(nextWarning ?? null);
        const warningEscalated =
            (nextState === 'captured' && (prevState !== 'captured' || nextSignature !== prevSignature)) ||
            (nextState === 'unavailable' && prevState !== 'unavailable');

        this.CapturedDataWarning = nextWarning;
        this.CapturedDataCheckState = nextState;
        if (warningEscalated) {
            MJNotificationService.Instance.CreateSimpleNotification(
                'Captured data status changed for this video production. Review the updated warning before sharing.',
                'warning',
                5000,
            );
            this.cdr.detectChanges();
            return false;
        }
        return true;
    }

    private async loadPermissions(
        token = this.modalLoadToken,
        artifact = this.Artifact,
        provider = this.ProviderToUse,
        currentUser = this.getEffectiveUser(provider),
        contextScope = this.getContextScope(provider, this._currentUser),
        manageLoading = true,
    ): Promise<void> {
        if (!artifact) return;

        if (manageLoading) {
            this.IsLoadingPermissions = true;
            this.cdr.markForCheck();
        }
        try {
            const perms = await this.permissionService.loadPermissions(artifact.ID, currentUser, provider);
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
                return;
            }
            this.Permissions = perms.map(p => ({
                ...p,
                isEditing: false,
                editingPermissions: {
                    canRead: p.canRead,
                    canShare: p.canShare,
                    canEdit: p.canEdit
                }
            }));
            this.cdr.detectChanges();
        } finally {
            if (manageLoading && this.isCurrentLoad(token, artifact.ID, contextScope)) {
                this.IsLoadingPermissions = false;
                this.cdr.markForCheck();
            }
        }
    }

    private async updateAvailablePermissions(
        token = this.modalLoadToken,
        artifact = this.Artifact,
        provider = this.ProviderToUse,
        currentUser = this.getEffectiveUser(provider),
        contextScope = this.getContextScope(provider, this._currentUser),
    ): Promise<void> {
        if (!artifact) return;

        // Check if current user is owner
        const isOwner = await this.permissionService.isOwner(artifact.ID, currentUser.ID, currentUser, provider);
        if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
            return;
        }

        // Check if user has share permission
        const hasSharePermission = await this.permissionService.checkPermission(
            artifact.ID,
            currentUser.ID,
            'share',
            currentUser,
            provider
        );
        if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
            return;
        }

        // Check edit permission
        const canEdit = await this.permissionService.checkPermission(
            artifact.ID,
            currentUser.ID,
            'edit',
            currentUser,
            provider
        );
        if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
            return;
        }

        // Allow modification if user is owner OR has Share permission
        this.CanModifyPermissions = isOwner || hasSharePermission;

        // Get user's current permissions
        const userPerms: ArtifactPermissionSet = {
            canRead: true,
            canShare: hasSharePermission,
            canEdit
        };

        this.AvailablePermissions = this.permissionService.getAvailablePermissions(userPerms, isOwner);

        console.log('Share modal permissions:', {
            artifactId: this.Artifact?.ID,
            userId: this.Artifact?.UserID,
            currentUserId: currentUser.ID,
            isOwner,
            availablePermissions: this.AvailablePermissions
        });

        this.cdr.detectChanges(); // zone.js 0.15: async permission checks don't trigger CD
    }

    GetExcludedUserIds(): string[] {
        const ids = this.Permissions.map(p => p.userId);
        const effectiveUser = this.getEffectiveUser();
        if (effectiveUser?.ID) {
            ids.push(effectiveUser.ID); // Can't share with yourself
        }
        if (this.Artifact?.UserID) {
            ids.push(this.Artifact.UserID); // Owner already has all permissions
        }
        return ids;
    }

    /** @deprecated Use {@link GetExcludedUserIds}. */
    getExcludedUserIds(): string[] {
        return this.GetExcludedUserIds();
    }

    OnUserSelected(user: UserSearchResult): void {
        // R12-M13: Selecting a new user supersedes any prior add-user selection so an earlier
        // add's trailing reload cannot clear this newly chosen user.
        this.activeAddMutationToken++;
        this.SelectedUser = user;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnUserSelected}. */
    onUserSelected(user: UserSearchResult): void {
        return this.OnUserSelected(user);
    }

    OnClearSelection(): void {
        // R11-H12 + R12-M13: Invalidate ONLY Add User mutations (never unrelated row edits/revokes).
        this.activeAddMutationToken++;
        this.removeActiveMutationKeysWithPrefix('add:');
        this.SelectedUser = null;
        this.NewPermissions = {
            canRead: true,
            canShare: false,
            canEdit: false
        };
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnClearSelection}. */
    onClearSelection(): void {
        return this.OnClearSelection();
    }

    async OnAddUser(): Promise<void> {
        const artifact = this.Artifact;
        const selectedUser = this.SelectedUser;
        if (this.isDestroyed || !selectedUser || !artifact || this.IsShareMutationDisabled || !this.IsOpen) return;

        // Snapshot target context at action entry and revalidate after every await (H4, H5, M3, M7).
        const token = this.modalLoadToken;
        const provider = this.ProviderToUse;
        const requestedPermissions: ArtifactPermissionSet = { ...this.NewPermissions };
        const currentUser = this.getEffectiveUser(provider);
        const contextScope = this.getContextScope(provider, this._currentUser);

        const addToken = ++this.activeAddMutationToken;
        const opKey = `add:${addToken}`;
        const isAddStillActive = (): boolean => this.activeAddMutationToken === addToken;
        this.activeMutationKeys.add(opKey);
        this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
        this.cdr.markForCheck();

        try {
            const isOwner = await this.permissionService.isOwner(artifact.ID, currentUser.ID, currentUser, provider);
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isAddStillActive)) return;

            const canShare = await this.permissionService.checkPermission(
                artifact.ID,
                currentUser.ID,
                'share',
                currentUser,
                provider
            );
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isAddStillActive)) return;

            const canEdit = await this.permissionService.checkPermission(
                artifact.ID,
                currentUser.ID,
                'edit',
                currentUser,
                provider
            );
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isAddStillActive)) return;

            const userPerms: ArtifactPermissionSet = {
                canRead: true,
                canShare,
                canEdit
            };

            if (!this.permissionService.validatePermissions(requestedPermissions, userPerms, isOwner)) {
                MJNotificationService.Instance.CreateSimpleNotification('You cannot grant permissions you do not have', 'warning', 4000);
                return;
            }

            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isAddStillActive)) return;
            const capturedDataOk = await this.verifyCapturedDataBeforeShareMutation(
                token,
                artifact,
                provider,
                currentUser,
                contextScope,
                isAddStillActive,
            );
            if (!capturedDataOk || !this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isAddStillActive)) return;
            const granted = await this.permissionService.grantPermission(
                artifact.ID,
                selectedUser.id,
                requestedPermissions,
                currentUser.ID,
                currentUser,
                provider,
                () => this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isAddStillActive),
            );
            if (granted === null) return;

            // R13-M1: Once the grant has persisted on the server, ALWAYS reload the access list
            // and emit Saved when the modal is still open on the same artifact/scope, even if the
            // user clicked Cancel after the write was already sent (so granted access is never hidden).
            // Pass manageLoading = false when this add was already cancelled so a background refresh
            // does not flip IsLoadingPermissions = true and abort a newly started action (R14-L1).
            if (!this.isCurrentLoad(token, artifact.ID, contextScope) || !this.IsOpen) return;
            await this.loadPermissions(token, artifact, provider, currentUser, contextScope, isAddStillActive());
            // Revalidate after final reload so switching artifacts/closing mid-reload never emits Saved (M3).
            if (!this.isCurrentLoad(token, artifact.ID, contextScope) || !this.IsOpen) return;
            // R12-M13: Only clear selection if this add operation was not cancelled or superseded by
            // a newer user selection during the final reload.
            if (isAddStillActive() && this.SelectedUser?.id === selectedUser.id) {
                this.SelectedUser = null;
                this.NewPermissions = {
                    canRead: true,
                    canShare: false,
                    canEdit: false
                };
                this.cdr.detectChanges();
            }
            this.Saved.emit();
        } catch (error) {
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) return;
            console.error('Error adding user:', error);
            MJNotificationService.Instance.CreateSimpleNotification('Failed to add user. Please try again.', 'error', 5000);
        } finally {
            this.activeMutationKeys.delete(opKey);
            if (!this.isDestroyed) {
                this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
                this.cdr.markForCheck();
            }
        }
    }

    /** @deprecated Use {@link OnAddUser}. */
    async onAddUser(): Promise<void> {
        return this.OnAddUser();
    }

    OnEditPermission(permission: PermissionDisplay): void {
        permission.isEditing = true;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnEditPermission}. */
    onEditPermission(permission: PermissionDisplay): void {
        return this.OnEditPermission(permission);
    }

    OnCancelEdit(permission: PermissionDisplay): void {
        // R11-H12 + R12-M13: Invalidate ONLY the edit mutation for this specific permission row
        // so cancelling an unrelated row edit never cancels an in-flight Add User grant or revoke.
        const permKey = NormalizeUUID(permission.id);
        const nextEditToken = (this.activeEditMutationTokens.get(permKey) ?? 0) + 1;
        this.activeEditMutationTokens.set(permKey, nextEditToken);
        this.removeActiveMutationKeysWithPrefix(`edit:${permKey}:`);
        permission.isEditing = false;
        permission.editingPermissions = {
            canRead: permission.canRead,
            canShare: permission.canShare,
            canEdit: permission.canEdit
        };
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnCancelEdit}. */
    onCancelEdit(permission: PermissionDisplay): void {
        return this.OnCancelEdit(permission);
    }

    async OnSavePermission(permission: PermissionDisplay): Promise<void> {
        const artifact = this.Artifact;
        if (this.isDestroyed || !artifact || this.IsShareMutationDisabled || !this.IsOpen) return;
        // Verify the permission row belongs to the active artifact (H5).
        if (!UUIDsEqual(permission.artifactId, artifact.ID)) return;

        const token = this.modalLoadToken;
        const provider = this.ProviderToUse;
        const requestedPermissions: ArtifactPermissionSet = { ...permission.editingPermissions };
        const currentUser = this.getEffectiveUser(provider);
        const contextScope = this.getContextScope(provider, this._currentUser);

        const permKey = NormalizeUUID(permission.id);
        const editToken = (this.activeEditMutationTokens.get(permKey) ?? 0) + 1;
        this.activeEditMutationTokens.set(permKey, editToken);
        const opKey = `edit:${permKey}:${editToken}`;
        const isEditStillActive = (): boolean => this.activeEditMutationTokens.get(permKey) === editToken;
        this.activeMutationKeys.add(opKey);
        this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
        this.cdr.markForCheck();

        try {
            const isOwner = await this.permissionService.isOwner(artifact.ID, currentUser.ID, currentUser, provider);
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive)) return;

            const canShare = await this.permissionService.checkPermission(
                artifact.ID,
                currentUser.ID,
                'share',
                currentUser,
                provider
            );
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive)) return;

            const canEdit = await this.permissionService.checkPermission(
                artifact.ID,
                currentUser.ID,
                'edit',
                currentUser,
                provider
            );
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive)) return;

            const userPerms: ArtifactPermissionSet = {
                canRead: true,
                canShare,
                canEdit
            };

            if (!this.permissionService.validatePermissions(requestedPermissions, userPerms, isOwner)) {
                MJNotificationService.Instance.CreateSimpleNotification('You cannot grant permissions you do not have', 'warning', 4000);
                return;
            }

            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive)) return;
            const capturedDataOk = await this.verifyCapturedDataBeforeShareMutation(
                token,
                artifact,
                provider,
                currentUser,
                contextScope,
                isEditStillActive,
            );
            if (!capturedDataOk || !this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive)) return;
            const updated = await this.permissionService.updatePermission(
                permission.id,
                requestedPermissions,
                currentUser,
                provider,
                artifact.ID,
                () => this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive),
            );

            if (!updated) {
                if (this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isEditStillActive)) {
                    MJNotificationService.Instance.CreateSimpleNotification('Failed to update permissions. Please try again.', 'error', 5000);
                }
                return;
            }
            // R13-M1: Once the update persisted on the server, ALWAYS reload and emit Saved while
            // on the same artifact/scope so cancelled-in-flight edits never display stale rights.
            if (!this.isCurrentLoad(token, artifact.ID, contextScope) || !this.IsOpen) return;
            await this.loadPermissions(token, artifact, provider, currentUser, contextScope, isEditStillActive());
            if (!this.isCurrentLoad(token, artifact.ID, contextScope) || !this.IsOpen) return;
            this.Saved.emit();
        } catch (error) {
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) return;
            console.error('Error updating permission:', error);
            MJNotificationService.Instance.CreateSimpleNotification('Failed to update permissions. Please try again.', 'error', 5000);
        } finally {
            this.activeMutationKeys.delete(opKey);
            if (!this.isDestroyed) {
                this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
                this.cdr.markForCheck();
            }
        }
    }

    /** @deprecated Use {@link OnSavePermission}. */
    async onSavePermission(permission: PermissionDisplay): Promise<void> {
        return this.OnSavePermission(permission);
    }

    async OnRevokePermission(permission: PermissionDisplay): Promise<void> {
        const artifact = this.Artifact;
        if (this.isDestroyed || !artifact || this.IsShareMutationDisabled || !this.IsOpen) return;
        // Verify the permission row belongs to the active artifact (H5).
        if (!UUIDsEqual(permission.artifactId, artifact.ID)) return;

        const token = this.modalLoadToken;
        const provider = this.ProviderToUse;
        const currentUser = this.getEffectiveUser(provider);
        const contextScope = this.getContextScope(provider, this._currentUser);

        const permKey = NormalizeUUID(permission.id);
        const revokeToken = (this.activeRevokeMutationTokens.get(permKey) ?? 0) + 1;
        this.activeRevokeMutationTokens.set(permKey, revokeToken);
        const opKey = `revoke:${permKey}:${revokeToken}`;
        const isRevokeStillActive = (): boolean => this.activeRevokeMutationTokens.get(permKey) === revokeToken;
        this.activeMutationKeys.add(opKey);
        this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
        this.cdr.markForCheck();
        try {
            if (!(await this.confirmService.ConfirmDelete({ title: 'Remove Access', message: `Remove ${permission.userName}'s access to this artifact?`, confirmText: 'Remove' }))) {
                return;
            }
            if (!this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isRevokeStillActive)) return;

            const revoked = await this.permissionService.revokePermission(
                permission.id,
                currentUser,
                provider,
                artifact.ID,
                () => this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isRevokeStillActive),
            );
            if (!revoked) {
                if (this.isActiveMutationContext(token, artifact.ID, provider, contextScope, isRevokeStillActive)) {
                    MJNotificationService.Instance.CreateSimpleNotification('Failed to revoke permission. Please try again.', 'error', 5000);
                }
                return;
            }
            if (!this.isCurrentLoad(token, artifact.ID, contextScope) || !this.IsOpen) return;
            await this.loadPermissions(token, artifact, provider, currentUser, contextScope, isRevokeStillActive());
            if (!this.isCurrentLoad(token, artifact.ID, contextScope) || !this.IsOpen) return;
            this.Saved.emit();
        } catch (error) {
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) return;
            console.error('Error revoking permission:', error);
            MJNotificationService.Instance.CreateSimpleNotification('Failed to revoke permission. Please try again.', 'error', 5000);
        } finally {
            this.activeMutationKeys.delete(opKey);
            if (!this.isDestroyed) {
                this.IsMutatingPermissions = this.activeMutationKeys.size > 0;
                this.cdr.markForCheck();
            }
        }
    }

    /** @deprecated Use {@link OnRevokePermission}. */
    async onRevokePermission(permission: PermissionDisplay): Promise<void> {
        return this.OnRevokePermission(permission);
    }

    public async LoadGuestShareLinks(
        token = this.modalLoadToken,
        contextScope = this.getContextScope(),
        provider = this.ProviderToUse,
    ): Promise<void> {
        const artifact = this.Artifact;
        if (this.isDestroyed || !artifact || !this.CanModifyPermissions || this.isVideoProductionArtifact(artifact)) {
            this.GuestLinks = [];
            return;
        }
        const guestLoadToken = ++this.guestLinksLoadToken;
        const isCurrentGuestLoad = (targetArtifactId: string): boolean =>
            guestLoadToken === this.guestLinksLoadToken &&
            this.isCurrentLoad(token, targetArtifactId, contextScope);

        this.IsLoadingGuestLinks = true;
        this.GuestLinksError = null;
        this.cdr.detectChanges();

        try {
            const cache = this.sessionCreatedUrls;
            const fallbackArtifactId = artifact.ID;
            const gqlProvider = provider as ExecuteGQLProvider;
            if (typeof gqlProvider?.ExecuteGQL !== 'function') {
                if (isCurrentGuestLoad(fallbackArtifactId)) {
                    this.GuestLinksError = 'Failed to load guest share links: GraphQL provider is unavailable.';
                    this.GuestLinks = [];
                }
                return;
            }
            const gqlData = await gqlProvider.ExecuteGQL(LIST_ARTIFACT_GUEST_SHARE_LINKS_GQL, {
                artifactId: fallbackArtifactId,
            });
            if (!isCurrentGuestLoad(fallbackArtifactId)) {
                return;
            }
            const payload = gqlData?.ListArtifactGuestShareLinks;
            if (!payload || !payload.Success) {
                this.GuestLinksError = payload?.ErrorMessage || 'Failed to load guest share links.';
                this.GuestLinks = [];
                return;
            }
            this.GuestLinks = (payload.Links ?? [])
                .filter((row) => typeof row.ID === 'string' && row.ID.length > 0)
                .map((row) => ({
                    ID: row.ID,
                    ArtifactID: row.ArtifactID || fallbackArtifactId,
                    ArtifactVersionID: row.ArtifactVersionID ?? null,
                    Label: row.Label ?? null,
                    ShareMode: row.ShareMode ?? 'Frozen',
                    ExpiresAt: row.ExpiresAt ?? null,
                    RevokedAt: row.RevokedAt ?? null,
                    __mj_CreatedAt: row.CreatedAt ?? null,
                    CreatedShareUrl: cache.get(this.getSessionGuestUrlKey(contextScope, row.ID)) ?? null,
                }));
        } catch (err) {
            if (isCurrentGuestLoad(artifact.ID)) {
                this.GuestLinksError = err instanceof Error ? err.message : 'Failed to load guest share links.';
                this.GuestLinks = [];
            }
        } finally {
            if (isCurrentGuestLoad(artifact.ID)) {
                this.IsLoadingGuestLinks = false;
                this.cdr.detectChanges();
            }
        }
    }

    public async CreateGuestShareLink(): Promise<void> {
        const artifact = this.Artifact;
        if (this.isDestroyed || !artifact || this.IsCreatingGuestLink || this.IsShareMutationDisabled || this.IsVideoProductionArtifact || !this.IsOpen) {
            return;
        }
        if (this.IsGuestShareDisabled) {
            const msg = 'External guest links are disabled for Diagrams and Workflows.';
            this.GuestLinksError = msg;
            MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
            this.cdr.detectChanges();
            return;
        }
        const token = this.modalLoadToken;
        const createToken = ++this.activeGuestCreateToken;
        const provider = this.ProviderToUse;
        const contextScope = this.getContextScope(provider, this.CurrentUser);
        this.IsCreatingGuestLink = true;
        this.GuestLinksError = null;
        this.cdr.detectChanges();

        try {
            const input: CreateGuestShareLinkInput = {
                ArtifactID: artifact.ID,
                ExpiresInHours: Number(this.GuestLinkExpiryHours) || 168,
                Label: this.GuestLinkLabel.trim() || undefined,
            };
            const op = new CreateGuestShareLinkOperation();
            const opResult = await op.Execute(input, { provider });
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
                return;
            }
            if (!opResult.Success || !opResult.Output) {
                const msg = opResult.ErrorMessage || 'Failed to create guest share link.';
                this.GuestLinksError = msg;
                MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }

            const fullUrl = this.buildFullGuestShareUrl(opResult.Output.ShareUrlPath, opResult.Output.Token);
            this.sessionCreatedUrls.set(this.getSessionGuestUrlKey(contextScope, opResult.Output.LinkID), fullUrl);
            this._newlyCreatedGuestLinkUrl = fullUrl;
            this.newlyCreatedGuestLinkScope = contextScope;
            this.GuestLinkLabel = '';
            MJNotificationService.Instance.CreateSimpleNotification('External guest link created', 'success', 3000);
            await this.LoadGuestShareLinks(token, contextScope, provider);
        } catch (err) {
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
                return;
            }
            const msg = err instanceof Error ? err.message : 'Failed to create guest share link.';
            this.GuestLinksError = msg;
            MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
        } finally {
            if (!this.isDestroyed && this.activeGuestCreateToken === createToken) {
                this.IsCreatingGuestLink = false;
                this.cdr.detectChanges();
            }
        }
    }

    public async CopyGuestShareUrl(url: string | null | undefined): Promise<boolean> {
        const trimmed = (url ?? '').trim();
        if (!trimmed) {
            return false;
        }
        // Require positive URL ownership in the active principal/provider scope before copying (R7-H2).
        const currentScope = this.getContextScope();
        if (this.lastModalContextScope !== null && this.lastModalContextScope !== currentScope) {
            this.sessionCreatedUrls.clear();
            this._newlyCreatedGuestLinkUrl = null;
            this.newlyCreatedGuestLinkScope = null;
            this.GuestLinks = [];
            this.cdr.markForCheck();
            return false;
        }
        const ownsUrl =
            (this._newlyCreatedGuestLinkUrl === trimmed && this.newlyCreatedGuestLinkScope === currentScope) ||
            Array.from(this.sessionCreatedUrls.entries()).some(
                ([key, value]) => key.startsWith(`${currentScope}:`) && value === trimmed,
            );
        if (!ownsUrl) {
            return false;
        }
        try {
            if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
                throw new Error('Clipboard API unavailable');
            }
            await navigator.clipboard.writeText(trimmed);
            MJNotificationService.Instance.CreateSimpleNotification('Guest link copied to clipboard', 'success', 3000);
            return true;
        } catch (err) {
            console.error('Failed to copy guest link:', err);
            MJNotificationService.Instance.CreateSimpleNotification(
                'Failed to copy link to clipboard. Please copy it manually.',
                'error',
                5000
            );
            return false;
        }
    }

    public async RevokeGuestShareLink(link: GuestShareLinkRow): Promise<void> {
        const artifact = this.Artifact;
        if (this.isDestroyed || !artifact || !link?.ID || this.IsShareMutationDisabled || !this.IsOpen) {
            return;
        }
        if (link.ArtifactID && !UUIDsEqual(link.ArtifactID, artifact.ID)) {
            return;
        }
        const token = this.modalLoadToken;
        const provider = this.ProviderToUse;
        const contextScope = this.getContextScope(provider, this.CurrentUser);

        const confirmed = await this.confirmService.ConfirmDelete({
            title: 'Revoke Guest Link',
            message: `Revoke "${link.Label || 'External guest link'}"? External guests using this link will lose access immediately.`,
            confirmText: 'Revoke',
        });
        if (!confirmed || !this.isActiveMutationContext(token, artifact.ID, provider, contextScope)) {
            return;
        }

        const revokeToken = ++this.activeGuestRevokeToken;
        this.RevokingGuestLinkId = link.ID;
        this.GuestLinksError = null;
        this.cdr.detectChanges();

        try {
            const input: RevokeGuestShareLinkInput = {
                ArtifactID: artifact.ID,
                VersionID: link.ArtifactVersionID ?? '',
                LinkID: link.ID,
            };
            const op = new RevokeGuestShareLinkOperation();
            const opResult = await op.Execute(input, { provider });
            if (opResult.Success) {
                // R11-M12: Always purge cached one-time URL & banner for the revoked link even if
                // the modal closed mid-revocation so reopening never shows a revoked URL banner.
                const revokedUrlKey = this.getSessionGuestUrlKey(contextScope, link.ID);
                const cachedRevokedUrl = this.sessionCreatedUrls.get(revokedUrlKey);
                this.sessionCreatedUrls.delete(revokedUrlKey);
                if (
                    this._newlyCreatedGuestLinkUrl &&
                    (this._newlyCreatedGuestLinkUrl === link.CreatedShareUrl ||
                        (cachedRevokedUrl && this._newlyCreatedGuestLinkUrl === cachedRevokedUrl))
                ) {
                    this._newlyCreatedGuestLinkUrl = null;
                    this.newlyCreatedGuestLinkScope = null;
                }
                // R12-M14: If the modal was closed and reopened for the same artifact/scope while
                // revocation was in flight, invalidate any pre-revocation list load, remove the
                // revoked row immediately, and refresh the reopened modal's guest-link list.
                const stillSameArtifactAndScope =
                    !this.isDestroyed &&
                    this._isOpen &&
                    Boolean(this._artifact && UUIDsEqual(this._artifact.ID, artifact.ID)) &&
                    this.getContextScope(this.ProviderToUse, this._currentUser) === contextScope;
                if (stillSameArtifactAndScope && !this.isCurrentLoad(token, artifact.ID, contextScope)) {
                    this.guestLinksLoadToken++;
                    this.IsLoadingGuestLinks = false;
                    this.GuestLinks = this.GuestLinks.filter((item) => !UUIDsEqual(item.ID, link.ID));
                    this.cdr.markForCheck();
                    void this.LoadGuestShareLinks(this.modalLoadToken, contextScope, this.ProviderToUse);
                    return;
                }
            }
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
                return;
            }
            if (!opResult.Success) {
                const msg = opResult.ErrorMessage || 'Failed to revoke guest link.';
                this.GuestLinksError = msg;
                MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }

            // Invalidate any earlier in-flight LoadGuestShareLinks response so it cannot resurrect
            // the revoked row (R9-M11), and clear IsLoadingGuestLinks since the invalidated request
            // will no longer clear its own loading flag (R10-M11).
            const hadOverlappingCreate = this.IsCreatingGuestLink;
            this.guestLinksLoadToken++;
            this.IsLoadingGuestLinks = false;
            this.GuestLinks = this.GuestLinks.filter((item) => !UUIDsEqual(item.ID, link.ID));
            MJNotificationService.Instance.CreateSimpleNotification('Guest link revoked', 'success', 3000);
            if (hadOverlappingCreate) {
                // R11-M12: Refresh the guest link list when a concurrent CreateGuestShareLink was
                // in flight so the newly created link is never lost when its earlier list was invalidated.
                void this.LoadGuestShareLinks(token, contextScope, provider);
            }
        } catch (err) {
            if (!this.isCurrentLoad(token, artifact.ID, contextScope)) {
                return;
            }
            const msg = err instanceof Error ? err.message : 'Failed to revoke guest link.';
            this.GuestLinksError = msg;
            MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
        } finally {
            if (!this.isDestroyed && this.activeGuestRevokeToken === revokeToken) {
                this.RevokingGuestLinkId = null;
                this.cdr.detectChanges();
            }
        }
    }

    public IsGuestLinkRevoking(linkId: string): boolean {
        return Boolean(this.RevokingGuestLinkId && UUIDsEqual(this.RevokingGuestLinkId, linkId));
    }

    public FormatGuestTimestamp(value: string | Date | null | undefined): string {
        if (!value) {
            return '';
        }
        const parsed = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(parsed.getTime())) {
            return value instanceof Date ? '' : value;
        }
        return parsed.toLocaleString();
    }

    private buildFullGuestShareUrl(shareUrlPath: string, token: string): string {
        const normalizedPath = shareUrlPath?.trim() || `/magic-link/redeem?token=${encodeURIComponent(token)}`;
        if (/^https?:\/\//i.test(normalizedPath)) {
            return normalizedPath;
        }
        const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
        const prefixed = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
        return `${origin}${prefixed}`;
    }

    onCancel(): void {
        this.cancelled.emit();
    }
}
