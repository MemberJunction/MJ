import { Component, OnInit, OnDestroy, AfterViewInit, ChangeDetectorRef, ViewContainerRef, ViewChild, ElementRef, HostListener, Output, EventEmitter, Type, inject, isDevMode } from '@angular/core';
import { AngularAdapterService } from '@memberjunction/ng-react';
import { Location } from '@angular/common';
import { ActivatedRoute, Router, NavigationEnd, NavigationError, NavigationCancel } from '@angular/router';
import { Subscription, combineLatest, Subject, BehaviorSubject } from 'rxjs';
import { filter, map, skip, takeUntil } from 'rxjs/operators';
import {
  ApplicationManager,
  WorkspaceStateManager,
  GoldenLayoutManager,
  BaseApplication,
  TabService,
  WorkspaceConfiguration,
  WorkspaceTab,
  AppAccessResult,
  NavItem,
  NOTETAKER_APPLICATION_ID,
  MEET_APPLICATION_ID,
  MeetActiveSessionService,
  type MeetActiveSessionSnapshot
} from '@memberjunction/ng-base-application';
import { Metadata, EntityInfo, LogStatus, LogError, StartupManager, CompositeKey, EncodeNewRecordValuesForURL, IsNewEntityRecordUrlId, NEW_ENTITY_RECORD_URL_ID, NEW_RECORD_VALUES_QUERY_PARAM, RecordUrlMatchesTab, ResourceUrlsEquivalent, type IMetadataProvider } from '@memberjunction/core';
import { IndexByUUID, MJEventType, MJGlobal, NormalizeUUID, uuidv4, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  BuildNavigationIntentFromConfig,
  INBOX_APPLICATION_ID,
  NormalizeNotificationIconClass,
  ParseAgentRequestConfig,
  SanitizeNotificationHexColor,
} from '@memberjunction/notifications-core';
import { EventCodes, NavigationService, SharedService, SYSTEM_APP_ID, TitleService, DeveloperModeService, ThemeService, HomeAppPinService, ActivityService, ActivityItem, SetRecordOpenStyle, RecordOpenStyle, IsRecordsRegionTab, IsRecordsTabConfiguration, NormalizeRecordIdForMatch, FormatEntityRecordDisplayTitle, ResolveRecordTabDisplayTitle, FORM_MODE_QUERY_PARAM, ReadStandardFormQuery, FindMovedNavItem, FindMovedNavItemApp, ResolveMovedNavItem, ResolveRetiredApplication } from '@memberjunction/ng-shared';
import { StartupValidationService } from '../services/startup-validation.service';
import { LazyModuleRegistry } from '../services/lazy-module-registry';
import { ScheduleChatWarmup } from './chat-warmup';
import { CONVERSATIONS_LAZY_CHUNK_ID } from '../resource-wrappers/conversations-lazy-config';
import { LogoGradient } from '@memberjunction/ng-shared-generic';
import { NavItemClickEvent } from './components/header/app-nav.component';
import {
  MJAuthBase,
  type DesktopBridgePlatform,
  type DesktopBridgeUpdateSnapshot,
  type DesktopCompanionRecentItem,
  type DesktopMiniBarStatePatch,
  type DesktopShellMenuAction,
  type DesktopShellNavigateEvent,
  type DesktopTitleBarOverlayTheme,
} from '@memberjunction/ng-auth-services';
import {
  DesktopShellIntegrationService,
  ValidateExplorerRelativePath,
  type DesktopTitleBarInsets,
  type ParsedExplorerDesktopDeepLink,
} from '../services/desktop-shell-integration.service';
import {
  DesktopCompanionSyncService,
  type DesktopCompanionUserInfo,
} from '../services/desktop-companion-sync.service';
import { MJNotificationService, OSNotificationService } from '@memberjunction/ng-notifications';
import {
  ExtractCommentAnchorQueryParams,
  NavigateToAgentRequestById,
  NavigateToNotificationTarget,
  NavigateToOSNotificationDeepLink,
} from '../user-notifications/notification-action.helpers';
import { UserAvatarService } from '@memberjunction/ng-user-avatar';
import { UserSharingCenterDialogService } from './services/user-sharing-center-dialog.service';
import { AboutDialogService } from './services/about-dialog.service';
import { ProfileDialogService } from './services/profile-dialog.service';
import { IsOmnibarAvailable, IsOmnibarEnabledForUser, OMNIBAR_PROMO_DISMISSED_KEY, OMNIBAR_USER_SETTING_KEY } from '../omnibar/omnibar-user-setting';
import { GetOmnibarShortcutLabel } from '../omnibar/omnibar-shortcut';
import { LoadingTheme, LoadingAnimationType, AnimationStep, getActiveTheme } from './loading-themes';
import { AppAccessDialogComponent, AppAccessDialogConfig, AppAccessDialogResult } from './components/dialogs/app-access-dialog.component';
import { TabContainerComponent } from './components/tabs/tab-container.component';
import { BaseUserMenu, UserMenuElement, UserMenuItem, UserMenuContext, isUserMenuDivider, ApplicationInfoRef } from '../user-menu';
import { MJUserImpersonationService } from '../user-impersonation';
import { MJUserEntity, InstanceConfigEngine, InteractiveFormsEngine, UserInfoEngine, type MJUserNotificationEntity, type MJUserNotificationTypeEntity } from '@memberjunction/core-entities';
import { CommandPaletteService } from '../command-palette/command-palette.service';
import { FileOpenService } from '@memberjunction/ng-file-storage';
import { FeedbackDialogService, FeedbackService } from '@memberjunction/ng-feedback';
import { MJDiagnosticsService } from '@memberjunction/ng-diagnostics';
import { GraphQLDataProvider, PACKAGE_VERSION } from '@memberjunction/graphql-dataprovider';

import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { AppSwitcherStyle } from './components/header/app-switcher.component';
import { ApplyShellChromePolicy, BaseShellChromePolicy, ShellChromeFlags } from './shell-chrome-policy';
import {
  ApplyShellChromeVisibilityToFlags,
  ShellChromePolicyService,
  ShellChromeVisibility,
  UNRESTRICTED_SHELL_CHROME_VISIBILITY
} from './services/shell-chrome-policy.service';
import { SetReadinessBeacon } from './readiness-beacon';
import { FindDashboardTabForUrl, OpenDashboardForUrl, ParseAppDashboardUrl } from './dashboard-tab-for-url';
import { ApplyDeepLinkToRestoredWorkspace } from './deep-link-workspace';
import {
  DEFAULT_TOUR_PREFERENCES,
  ExplorerAppTourGroup,
  ExplorerLearningPathSummary,
  ExplorerTourHost,
} from '../tours/explorer-tour-host.service';
import {
  ComputeTypicalTourStepCount,
  TourDefinition,
  TourPreferences,
  TourSessionGuideMode,
  TourSessionView,
} from '@memberjunction/tours-runtime';
import type { MJTourHostComponent, TourPendingOffer } from '@memberjunction/ng-tours';
import { AppShellContext, BaseAppShellRegion } from './app-shell-region';
import { ResolveAppShellLayout } from './app-shell-layout-resolver';
import { AppShellNavState } from './app-shell-nav-state';
import { FindRegionLandmarkProblems, IsFocusInSwappableChrome } from './app-shell-region-a11y';
/** Cancelable event emitted when the user clicks the shell header logo button. */
export interface LogoClickedEvent {
  Cancel: boolean;
  AppId: string | null;
  OriginalEvent: MouseEvent | Event;
}

/** Standard Explorer `.shell-header` height in px synced to Windows/Linux native `titleBarOverlay`. */
export const DESKTOP_TITLEBAR_OVERLAY_HEIGHT_PX = 60; // Matches Explorer's 60px .shell-header height

/** Compact tear-off `.shell-header` height in px synced to Windows/Linux native `titleBarOverlay`. */
export const DESKTOP_TEAROFF_TITLEBAR_OVERLAY_HEIGHT_PX = 40; // Matches .shell-container--tearoff > .shell-header height

/** Window in ms to suppress duplicate cross-channel dispatch when legacy Electron hosts emit both DeepLinkIntent$ and MainNavigate$. */
export const DESKTOP_NAV_DEDUP_WINDOW_MS = 500; // Coalesces back-to-back dual IPC emissions for one deep link while allowing intentional repeat clicks

const ZERO_DESKTOP_TITLEBAR_INSETS: DesktopTitleBarInsets = { LeftPx: 0, RightPx: 0 };
const CSS_HEX_COLOR_REGEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CSS_RGB_NUMBER_REGEX = /^[0-9]+(?:\.[0-9]+)?$/;
const CSS_RGB_ALPHA_REGEX = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)%?$/;

function parseCssRgbColor(raw: string): readonly [string, string, string, string | undefined] | null {
  const lower = raw.toLowerCase();
  const isRgba = lower.startsWith('rgba(');
  if (!isRgba && !lower.startsWith('rgb(')) {
    return null;
  }
  if (!raw.endsWith(')')) {
    return null;
  }
  const inner = raw.slice(isRgba ? 5 : 4, -1).trim();
  if (!inner || inner.length > 128) {
    return null;
  }
  const slashIdx = inner.indexOf('/');
  const colorPart = slashIdx >= 0 ? inner.slice(0, slashIdx).trim() : inner;
  const slashAlpha = slashIdx >= 0 ? inner.slice(slashIdx + 1).trim() : undefined;
  if (slashIdx >= 0 && (!slashAlpha || slashAlpha.indexOf('/') >= 0)) {
    return null;
  }
  const tokens = colorPart.includes(',')
    ? colorPart.split(',').map((part) => part.trim())
    : colorPart.split(/\s+/);
  if (slashIdx >= 0 && tokens.length !== 3) {
    return null;
  }
  if (tokens.length !== 3 && tokens.length !== 4) {
    return null;
  }
  const [r, g, b, commaAlpha] = tokens;
  if (!CSS_RGB_NUMBER_REGEX.test(r) || !CSS_RGB_NUMBER_REGEX.test(g) || !CSS_RGB_NUMBER_REGEX.test(b)) {
    return null;
  }
  const alpha = slashAlpha ?? commaAlpha;
  if (alpha !== undefined && !CSS_RGB_ALPHA_REGEX.test(alpha)) {
    return null;
  }
  return [r, g, b, alpha];
}

/** Options forwarded when opening a Chat conversation from a desktop deep link or companion overlay. */
export interface DesktopChatNavigationOptions {
  readonly ConversationId?: string;
  readonly MessageId?: string;
  readonly PromptText?: string;
  readonly AgentId?: string;
  readonly AgentName?: string;
  readonly VoiceSessionActive?: boolean;
}

/** Callbacks required to dispatch parsed `mj://` deep links and `MainNavigate$` events inside the shell. */
export interface DesktopNavigationDispatchTargets {
  readonly OpenChat: (options: DesktopChatNavigationOptions) => Promise<boolean>;
  readonly OpenDashboard: (dashboardId: string) => void;
  readonly TearOffDashboard: (dashboardId: string) => Promise<boolean>;
  readonly OpenEntityRecord: (entityName: string, recordId: string) => boolean;
  readonly SwitchAppBySlug: (appSlug: string) => Promise<boolean>;
  readonly NavigateByUrl: (relativePath: string) => Promise<boolean>;
  readonly OpenApprovalRequest?: (requestId: string) => Promise<boolean>;
  readonly OpenNotificationTarget?: (notificationId: string) => Promise<boolean>;
}

/** Callbacks required to dispatch native OS menu actions inside the shell. */
export interface DesktopMenuActionTargets {
  readonly CloseActiveTab: () => boolean;
  readonly ReopenLastClosedTab: () => boolean;
  readonly OpenOmnibar: () => void;
  readonly NavigateBack: () => void;
  readonly NavigateForward: () => void;
  readonly TearOffActiveTab: () => Promise<boolean>;
  readonly SwitchWorkspace: () => Promise<boolean>;
  readonly ManageWorkspaces: () => Promise<boolean>;
  readonly CheckForUpdates: () => Promise<DesktopBridgeUpdateSnapshot | null>;
}

/**
 * Normalizes a CSS color value read from `getComputedStyle()` (`#rgb`, `#rrggbb`, `rgb(...)`,
 * `rgba(...)`, or `'transparent'`) into a valid Electron `titleBarOverlay` hex/transparent color.
 */
export function NormalizeCssColorForTitleBarOverlay(rawColor: string | null | undefined): string | null {
  if (typeof rawColor !== 'string') {
    return null;
  }
  const trimmed = rawColor.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.toLowerCase() === 'transparent') {
    return 'transparent';
  }
  if (CSS_HEX_COLOR_REGEX.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const rgbParts = parseCssRgbColor(trimmed);
  if (!rgbParts) {
    return null;
  }
  const r = clampRgbChannel(Number(rgbParts[0]));
  const g = clampRgbChannel(Number(rgbParts[1]));
  const b = clampRgbChannel(Number(rgbParts[2]));
  const alphaHex = parseRgbAlphaToHex(rgbParts[3]);
  return `#${toTwoDigitHex(r)}${toTwoDigitHex(g)}${toTwoDigitHex(b)}${alphaHex}`;
}

/**
 * Resolves Windows/Linux native `titleBarOverlay` colors from computed semantic `--mj-*` CSS
 * tokens on the root element, returning `null` if tokens are unavailable.
 */
export function ResolveDesktopTitleBarOverlayTheme(
  computedStyle: Pick<CSSStyleDeclaration, 'getPropertyValue'> | null,
  heightPx: number = DESKTOP_TITLEBAR_OVERLAY_HEIGHT_PX
): DesktopTitleBarOverlayTheme | null {
  if (!computedStyle) {
    return null;
  }
  const color = NormalizeCssColorForTitleBarOverlay(computedStyle.getPropertyValue('--mj-bg-surface'));
  const symbolColor = NormalizeCssColorForTitleBarOverlay(computedStyle.getPropertyValue('--mj-text-primary'));
  if (!color || !symbolColor) {
    return null;
  }
  return {
    Color: color,
    SymbolColor: symbolColor,
    Height: heightPx,
  };
}

/** Extracts the display version from a desktop update snapshot when an update is ready to apply. */
export function ResolveDesktopUpdateReadyVersion(snapshot: DesktopBridgeUpdateSnapshot | null | undefined): string | null {
  if (!snapshot || snapshot.status !== 'ready-to-apply') {
    return null;
  }
  const target = typeof snapshot.targetVersion === 'string' ? snapshot.targetVersion.trim() : '';
  if (target) {
    return target;
  }
  const current = typeof snapshot.currentVersion === 'string' ? snapshot.currentVersion.trim() : '';
  return current || 'latest';
}

/** Maps a live `MeetActiveSessionSnapshot` into a strongly-typed Desktop Floating Mini-Bar patch. */
export function MapMeetSessionToMiniBarPatch(snapshot: MeetActiveSessionSnapshot | null): DesktopMiniBarStatePatch {
  if (!snapshot) {
    return {
      Active: false,
      Status: 'disconnected',
      MicrophoneEnabled: false,
      CameraEnabled: false,
      ScreenShareEnabled: false,
    };
  }
  return {
    Active: true,
    Status: 'connected',
    RoomName: snapshot.RoomName,
    MicrophoneEnabled: snapshot.MicrophoneEnabled,
    CameraEnabled: snapshot.CameraEnabled,
    ScreenShareEnabled: snapshot.ScreenShareEnabled,
    StartedAtEpochMs: snapshot.StartedAt,
    ...(snapshot.ActiveSpeakerName ? { ActiveSpeakerName: snapshot.ActiveSpeakerName } : {}),
  };
}

/** Resolves a validated relative Explorer path for tearing off the active tab into a new desktop window. */
export function ResolveDesktopCurrentTabRelativePath(
  routerUrl: string | null | undefined,
  locationPathname?: string,
  locationSearch?: string
): string | null {
  const fromRouter = routerUrl ? ValidateExplorerRelativePath(routerUrl) : null;
  if (fromRouter) {
    return fromRouter;
  }
  if (typeof locationPathname === 'string' && locationPathname.length > 0) {
    return ValidateExplorerRelativePath(`${locationPathname}${locationSearch ?? ''}`);
  }
  return null;
}

/** Resolves the active API/server URL for desktop companion sync from a `GraphQLDataProvider`. */
export function ResolveDesktopCompanionServerUrl(provider: IMetadataProvider | null | undefined): string | null {
  if (!(provider instanceof GraphQLDataProvider)) {
    return null;
  }
  const candidate = provider.ConfigData?.MJAPIURL || provider.ConfigData?.URL;
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : null;
}

/** Resolves the active brand display name for desktop companion sync from `TitleService` or `document.title`. */
export function ResolveDesktopCompanionBrandName(
  titleService?: Pick<TitleService, 'GetBaseTitle'> | null,
  documentTitle?: string | null
): string | null {
  const fromTitleService =
    typeof titleService?.GetBaseTitle === 'function' ? titleService.GetBaseTitle() : undefined;
  if (typeof fromTitleService === 'string' && fromTitleService.trim().length > 0) {
    return fromTitleService.trim();
  }
  if (typeof documentTitle === 'string' && documentTitle.trim().length > 0) {
    return documentTitle.trim();
  }
  return null;
}

/** Minimal projection of `MJ: User Notifications` accepted by {@link MapUserNotificationsToCompanionItems}. */
export type CompanionNotificationInput = Pick<
  MJUserNotificationEntity,
  'ID' | 'Title' | 'Message' | 'ResourceRecordID'
> &
  Partial<
    Pick<
      MJUserNotificationEntity,
      | 'NeedsAction'
      | 'Priority'
      | 'Unread'
      | '__mj_CreatedAt'
      | 'NotificationTypeID'
      | 'NotificationType'
      | 'ResourceTypeID'
      | 'ResourceType'
      | 'ResourceConfiguration'
      | 'SourceApplication'
      | 'SourceAgent'
      | 'SourceConversationDetailID'
      | 'SourceInboxMessageID'
    >
  >;

/** Minimal projection of `MJ: User Notification Types` accepted by {@link MapUserNotificationsToCompanionItems}. */
export type CompanionNotificationTypeInput = Pick<MJUserNotificationTypeEntity, 'ID' | 'Name' | 'Icon' | 'Color'>;

function isReadonlyArray<T>(value: readonly T[] | null | undefined): value is readonly T[] {
  return Array.isArray(value);
}

function readCachedNotificationTypes(): readonly MJUserNotificationTypeEntity[] {
  try {
    return UserInfoEngine.Instance.NotificationTypes ?? [];
  } catch {
    return [];
  }
}

function readTrimmedOptional(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseNotificationConfigRecord(rawConfig: string | undefined): Record<string, unknown> {
  if (!rawConfig) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(rawConfig);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function readConfigField(config: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = config[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

function formatCommentAnchorSuffix(config: Record<string, unknown>): string {
  const anchorParams = ExtractCommentAnchorQueryParams(config);
  const entries = Object.entries(anchorParams);
  return entries.length > 0 ? `?${new URLSearchParams(entries).toString()}` : '';
}

function resolveNotificationTargetFields(
  notification: CompanionNotificationInput
): Partial<DesktopCompanionRecentItem> {
  const resourceTypeName = readTrimmedOptional(notification.ResourceType);
  const resourceRecordId = readTrimmedOptional(notification.ResourceRecordID);
  const rawConfig = readTrimmedOptional(notification.ResourceConfiguration);
  const config = parseNotificationConfigRecord(rawConfig);
  const typeKey = (readConfigField(config, 'type') ?? '').toLowerCase();
  const rtKey = (resourceTypeName ?? readConfigField(config, 'ResourceTypeName') ?? '').toLowerCase();
  const sourceInboxMessageId = readTrimmedOptional(notification.SourceInboxMessageID);

  if (typeKey === 'agent-request') {
    const agentReq = rawConfig ? ParseAgentRequestConfig(rawConfig, resourceRecordId) : null;
    if (agentReq?.RequestID) {
      return {
        ApprovalId: agentReq.RequestID,
        TargetWebPath: `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(agentReq.RequestID)}`,
      };
    }
  }

  if (typeKey === 'meet-room') {
    const room = readConfigField(config, 'room');
    const suffix = room ? `?room=${encodeURIComponent(room)}` : '';
    return { TargetWebPath: `/app/Meet/Live%20Room${suffix}` };
  }

  if (typeKey === 'meeting' || typeKey === 'meeting-invitation') {
    const meetingId = readConfigField(config, 'meetingId', 'MeetingID') ?? resourceRecordId;
    const suffix = meetingId ? `?meetingId=${encodeURIComponent(meetingId)}` : '';
    return { TargetWebPath: `/app/Meet/Meetings${suffix}` };
  }

  if (typeKey === 'userroutine') {
    const convId = readConfigField(config, 'conversationId', 'ConversationID');
    if (convId) {
      return { ConversationId: convId };
    }
    const routineId = readConfigField(config, 'routineId', 'RoutineID') ?? resourceRecordId;
    if (routineId) {
      return { TargetWebPath: `/app/Routines/My%20Routines?routine=${encodeURIComponent(routineId)}` };
    }
  }

  if (rtKey === 'artifacts' || rtKey === 'artifact') {
    const artifactId = readConfigField(config, 'artifactId', 'ArtifactID') ?? resourceRecordId;
    if (artifactId) {
      return { TargetWebPath: `/resource/artifact/${encodeURIComponent(artifactId)}${formatCommentAnchorSuffix(config)}` };
    }
  }

  if (rtKey === 'meetings' || rtKey === 'meeting' || rtKey === 'mj: meetings') {
    const meetingId = readConfigField(config, 'meetingId', 'MeetingID') ?? resourceRecordId;
    const suffix = meetingId ? `?meetingId=${encodeURIComponent(meetingId)}` : '';
    return { TargetWebPath: `/app/Meet/Meetings${suffix}` };
  }

  if (rtKey === 'inbox threads' || rtKey === 'mj: inbox threads') {
    const threadId = readConfigField(config, 'threadId', 'ThreadID') ?? resourceRecordId;
    if (threadId) {
      return {
        InboxThreadKey: threadId,
        ...(sourceInboxMessageId ? { MessageId: sourceInboxMessageId } : {}),
      };
    }
  }

  const intent = BuildNavigationIntentFromConfig(rawConfig, resourceTypeName, resourceRecordId);
  if (intent) {
    switch (intent.Kind) {
      case 'conversation':
        return {
          ...(intent.ConversationID ? { ConversationId: intent.ConversationID } : {}),
          ...(intent.MessageID ? { MessageId: intent.MessageID } : {}),
        };
      case 'dashboard':
        return intent.DashboardID ? { DashboardId: intent.DashboardID } : {};
      case 'record': {
        if (!intent.EntityName || !intent.RecordID) {
          return {};
        }
        const entityLower = intent.EntityName.trim().toLowerCase();
        if (entityLower === 'mj: artifacts') {
          return {
            TargetWebPath: `/resource/artifact/${encodeURIComponent(intent.RecordID)}${formatCommentAnchorSuffix(config)}`,
          };
        }
        if (entityLower === 'mj: meetings') {
          return { TargetWebPath: `/app/Meet/Meetings?meetingId=${encodeURIComponent(intent.RecordID)}` };
        }
        if (entityLower === 'mj: inbox threads') {
          return {
            InboxThreadKey: intent.RecordID,
            ...(sourceInboxMessageId ? { MessageId: sourceInboxMessageId } : {}),
          };
        }
        const anchorSuffix = formatCommentAnchorSuffix(config);
        return {
          EntityName: intent.EntityName,
          RecordKey: intent.RecordID,
          ...(anchorSuffix
            ? {
                TargetWebPath: `/resource/record/${encodeURIComponent(intent.EntityName)}/${encodeURIComponent(intent.RecordID)}${anchorSuffix}`,
              }
            : {}),
        };
      }
      case 'view':
        return intent.ViewID ? { TargetWebPath: `/resource/view/${encodeURIComponent(intent.ViewID)}` } : {};
      case 'query':
        return intent.QueryID ? { TargetWebPath: `/resource/query/${encodeURIComponent(intent.QueryID)}` } : {};
      case 'inbox':
        if (intent.ThreadID) {
          return {
            InboxThreadKey: intent.ThreadID,
            ...(intent.MessageID ? { MessageId: intent.MessageID } : {}),
          };
        }
        if (intent.MessageID) {
          return { EntityName: 'MJ: Inbox Messages', RecordKey: intent.MessageID };
        }
        return {};
      default:
        return {};
    }
  }

  const configThreadId = readConfigField(config, 'threadId', 'ThreadID');
  if (configThreadId) {
    const inboxMessageId = readConfigField(config, 'messageId', 'MessageID') ?? sourceInboxMessageId;
    return {
      InboxThreadKey: configThreadId,
      ...(inboxMessageId ? { MessageId: inboxMessageId } : {}),
    };
  }

  if (sourceInboxMessageId) {
    // SourceInboxMessageID is an MJ: Inbox Messages ID (not a ThreadID); route via the entity
    // record opener (`InboxMessageRecordOpener`) so Explorer resolves its parent ThreadID cleanly.
    return { EntityName: 'MJ: Inbox Messages', RecordKey: sourceInboxMessageId };
  }
  return {};
}

/** Maps `MJ: User Notifications` records into rich, resource-routable desktop companion tray items. */
export function MapUserNotificationsToCompanionItems(
  notifications: readonly CompanionNotificationInput[] | null | undefined,
  notificationTypes?: readonly CompanionNotificationTypeInput[]
): DesktopCompanionRecentItem[] {
  if (!isReadonlyArray(notifications) || notifications.length === 0) {
    return [];
  }
  const resolvedTypes: readonly CompanionNotificationTypeInput[] = isReadonlyArray(notificationTypes)
    ? notificationTypes
    : readCachedNotificationTypes();
  const typesById: UUIDMap<CompanionNotificationTypeInput> = IndexByUUID<CompanionNotificationTypeInput>(resolvedTypes);
  const items: DesktopCompanionRecentItem[] = [];
  for (const notification of notifications) {
    const id = readTrimmedOptional(notification?.ID);
    if (!id) {
      continue;
    }
    const rawTitle = readTrimmedOptional(notification.Title) ?? '';
    const rawMessage = readTrimmedOptional(notification.Message) ?? '';
    const title = rawTitle || rawMessage || 'Notification';
    const subtitle = rawTitle && rawMessage && rawMessage !== rawTitle ? rawMessage : undefined;
    const recordKey = readTrimmedOptional(notification.ResourceRecordID);
    const createdAt =
      notification.__mj_CreatedAt instanceof Date
        ? notification.__mj_CreatedAt.toISOString()
        : typeof notification.__mj_CreatedAt === 'string'
          ? readTrimmedOptional(notification.__mj_CreatedAt)
          : undefined;
    const priority =
      notification.Priority === 'Low' || notification.Priority === 'Normal' || notification.Priority === 'High'
        ? notification.Priority
        : undefined;
    const typeEntity: CompanionNotificationTypeInput | undefined = notification.NotificationTypeID
      ? typesById.Get(notification.NotificationTypeID)
      : undefined;
    const iconClass = typeEntity?.Icon?.trim() ? NormalizeNotificationIconClass(typeEntity.Icon) : undefined;
    const accentColor = SanitizeNotificationHexColor(typeEntity?.Color) ?? undefined;
    const categoryLabel = readTrimmedOptional(notification.NotificationType) ?? readTrimmedOptional(typeEntity?.Name);
    const sourceLabel = readTrimmedOptional(notification.SourceAgent) ?? readTrimmedOptional(notification.SourceApplication);
    const resourceTypeId = readTrimmedOptional(notification.ResourceTypeID);
    const resourceTypeName = readTrimmedOptional(notification.ResourceType);
    const resourceConfiguration = readTrimmedOptional(notification.ResourceConfiguration);
    const targetFields = resolveNotificationTargetFields(notification);

    items.push({
      Id: id,
      Kind: 'notification',
      Title: title,
      NotificationId: id,
      InboxPath: `/app/inbox?notification=${encodeURIComponent(id)}`,
      ...(subtitle ? { Subtitle: subtitle } : {}),
      ...(recordKey ? { RecordKey: recordKey } : {}),
      ...(typeof notification.NeedsAction === 'boolean' ? { NeedsAction: notification.NeedsAction } : {}),
      ...(priority ? { Priority: priority } : {}),
      ...(typeof notification.Unread === 'boolean' ? { IsUnread: notification.Unread } : {}),
      ...(createdAt ? { CreatedAt: createdAt } : {}),
      ...(iconClass ? { IconClass: iconClass } : {}),
      ...(accentColor ? { AccentColor: accentColor } : {}),
      ...(categoryLabel ? { CategoryLabel: categoryLabel } : {}),
      ...(sourceLabel ? { SourceLabel: sourceLabel } : {}),
      ...(resourceTypeId ? { ResourceTypeId: resourceTypeId } : {}),
      ...(resourceTypeName ? { ResourceTypeName: resourceTypeName } : {}),
      ...(resourceTypeName && recordKey ? { ResourceRecordId: recordKey } : {}),
      ...(resourceConfiguration ? { ResourceConfiguration: resourceConfiguration } : {}),
      ...targetFields,
    });
  }
  return items;
}

/** Computes a canonical deduplication key for a parsed desktop deep-link intent. */
export function BuildDesktopDeepLinkDedupKey(intent: ParsedExplorerDesktopDeepLink): string | null {
  switch (intent.Kind) {
    case 'chat':
      return `chat:${intent.ConversationId}`;
    case 'dashboard':
      return `dashboard:${intent.DashboardId}:${intent.TearOff ? 'tearoff' : 'inline'}`;
    case 'record':
      return `record:${intent.EntityName.trim().toLowerCase()}:${intent.RecordId}`;
    case 'app':
      return `app:${intent.AppSlug.trim().toLowerCase()}`;
    case 'approval':
      return `approval:${intent.ApprovalId}`;
    case 'notetaker':
      return `notetaker:${intent.SessionId}`;
    case 'open': {
      const validated = ValidateExplorerRelativePath(intent.WebPath);
      return validated ? `open:${validated}` : null;
    }
  }
}

/** Computes a canonical deduplication key for a main-process navigate event when it mirrors a deep-link intent. */
export function BuildDesktopMainNavigateDedupKey(event: DesktopShellNavigateEvent): string | null {
  if (event.ApprovalId) {
    return `approval:${event.ApprovalId}`;
  }
  if (typeof event.WebPath === 'string') {
    const validated = ValidateExplorerRelativePath(event.WebPath);
    if (validated) {
      return `open:${validated}`;
    }
  }
  if (event.EntityName && event.RecordKey) {
    return `record:${event.EntityName.trim().toLowerCase()}:${event.RecordKey}`;
  }
  if (event.DashboardId) {
    return `dashboard:${event.DashboardId}:inline`;
  }
  if (event.AppSlug) {
    return `app:${event.AppSlug.trim().toLowerCase()}`;
  }
  if (event.ChatConversationId && !event.PromptText && !event.VoiceSessionActive) {
    return `chat:${event.ChatConversationId}`;
  }
  return null;
}

function isGenericInboxFallbackWebPath(rawPath: string): boolean {
  try {
    const parsed = new URL(rawPath, 'https://mj-local.invalid');
    if (parsed.pathname.replace(/\/+$/, '').toLowerCase() !== '/app/inbox') {
      return false;
    }
    return !parsed.searchParams.has('thread') && !parsed.searchParams.has('message');
  } catch {
    return /^\/app\/inbox(?:\?(?!.*(?:^|&)(?:thread|message)=)|$)/i.test(rawPath);
  }
}

function dispatchApprovalRequestNavigation(
  requestId: string,
  targets: DesktopNavigationDispatchTargets,
  fallbackWebPath?: string
): Promise<boolean> {
  if (targets.OpenApprovalRequest) {
    return targets.OpenApprovalRequest(requestId);
  }
  const validatedFallback = fallbackWebPath ? ValidateExplorerRelativePath(fallbackWebPath) : null;
  return targets.NavigateByUrl(
    validatedFallback ?? `/app/AI/Agent%20Requests?requestId=${encodeURIComponent(requestId)}`
  );
}

/** Routes a parsed `mj://` deep-link intent using shell navigation targets. */
export async function DispatchDesktopDeepLinkIntent(
  intent: ParsedExplorerDesktopDeepLink,
  targets: DesktopNavigationDispatchTargets
): Promise<boolean> {
  switch (intent.Kind) {
    case 'chat':
      return targets.OpenChat({ ConversationId: intent.ConversationId });
    case 'dashboard':
      if (intent.TearOff) {
        return targets.TearOffDashboard(intent.DashboardId);
      }
      targets.OpenDashboard(intent.DashboardId);
      return true;
    case 'record':
      return targets.OpenEntityRecord(intent.EntityName, intent.RecordId);
    case 'app':
      return targets.SwitchAppBySlug(intent.AppSlug);
    case 'approval':
      return dispatchApprovalRequestNavigation(intent.ApprovalId, targets);
    case 'notetaker':
      return targets.OpenEntityRecord('MJ: Notetaker Sessions', intent.SessionId);
    case 'open': {
      const validated = ValidateExplorerRelativePath(intent.WebPath);
      if (!validated) {
        return false;
      }
      return targets.NavigateByUrl(validated);
    }
  }
}

/** Routes an Electron `mj:shell:navigate` event from companion overlays or main-process triggers. */
export async function DispatchDesktopMainNavigateEvent(
  event: DesktopShellNavigateEvent,
  targets: DesktopNavigationDispatchTargets
): Promise<boolean> {
  if (event.ApprovalId) {
    return dispatchApprovalRequestNavigation(event.ApprovalId, targets, event.WebPath);
  }
  const isGenericInboxNotificationWebPath =
    typeof event.WebPath === 'string' &&
    !event.InboxThreadKey &&
    isGenericInboxFallbackWebPath(event.WebPath.trim());
  if (event.NotificationId && isGenericInboxNotificationWebPath && targets.OpenNotificationTarget) {
    if (await targets.OpenNotificationTarget(event.NotificationId)) {
      return true;
    }
  }
  if (typeof event.WebPath === 'string') {
    const validated = ValidateExplorerRelativePath(event.WebPath);
    if (validated) {
      return targets.NavigateByUrl(validated);
    }
  }
  if (event.EntityName && event.RecordKey) {
    return targets.OpenEntityRecord(event.EntityName, event.RecordKey);
  }
  if (event.DashboardId) {
    targets.OpenDashboard(event.DashboardId);
    return true;
  }
  if (event.AppSlug) {
    return targets.SwitchAppBySlug(event.AppSlug);
  }
  if (event.Route === 'chat' || event.ChatConversationId || event.PromptText || event.VoiceSessionActive) {
    return targets.OpenChat({
      ConversationId: event.ChatConversationId,
      MessageId: event.MessageId,
      PromptText: event.PromptText,
      AgentId: event.AgentId,
      AgentName: event.AgentName,
      VoiceSessionActive: event.VoiceSessionActive,
    });
  }
  if (event.NotificationId && targets.OpenNotificationTarget) {
    return targets.OpenNotificationTarget(event.NotificationId);
  }
  if (event.Route === 'dashboards') {
    return targets.SwitchAppBySlug('Home');
  }
  return false;
}

/** Dispatches a native OS application menu action inside the connected MJ Explorer shell. */
export async function DispatchDesktopMenuAction(
  action: DesktopShellMenuAction,
  targets: DesktopMenuActionTargets
): Promise<boolean> {
  switch (action) {
    case 'close-tab':
      return targets.CloseActiveTab();
    case 'reopen-tab':
      return targets.ReopenLastClosedTab();
    case 'omnibar':
      targets.OpenOmnibar();
      return true;
    case 'back':
      targets.NavigateBack();
      return true;
    case 'forward':
      targets.NavigateForward();
      return true;
    case 'tear-off-active-tab':
      return targets.TearOffActiveTab();
    case 'switch-workspace':
      return targets.SwitchWorkspace();
    case 'manage-workspaces':
      return targets.ManageWorkspaces();
    case 'check-for-updates':
      await targets.CheckForUpdates();
      return true;
    case 'new-window':
      return false;
  }
}

function clampRgbChannel(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(255, Math.round(value)));
}

function toTwoDigitHex(channel: number): string {
  return channel.toString(16).padStart(2, '0');
}

function parseRgbAlphaToHex(rawAlpha: string | undefined): string {
  if (!rawAlpha) {
    return '';
  }
  const normalized = rawAlpha.endsWith('%')
    ? Number(rawAlpha.slice(0, -1)) / 100
    : Number(rawAlpha);
  if (!Number.isFinite(normalized) || normalized >= 1) {
    return '';
  }
  const clamped = Math.max(0, Math.min(1, normalized));
  return toTwoDigitHex(Math.round(clamped * 255));
}

/**
 * Main shell component for the new Explorer UX.
 *
 * Provides:
 * - App-centric header with app switcher and nav items
 * - Golden Layout-based tab container
 * - Unified workspace state management
 */

@Component({
  standalone: false,
  selector: 'mj-shell',
  templateUrl: './shell.component.html',
  styleUrls: ['./shell.component.css']
})
export class ShellComponent extends BaseAngularComponent implements OnInit, OnDestroy, AfterViewInit {
  private subscriptions: Subscription[] = [];
  private chatWarmup?: Subscription;
  private urlBasedNavigation = false; // Track if we're loading from a URL
  /** Newest workspace configuration emission — see the staleness guard in the Configuration subscription */
  private latestSyncedConfig: WorkspaceConfiguration | null = null;
  private urlSyncGeneration = 0;
  private initialNavigationComplete = false; // Track if initial navigation has completed

  /** Emitted synchronously when the header logo button is clicked; set `Cancel = true` to suppress default home navigation. */
  @Output() public readonly LogoClicked = new EventEmitter<LogoClickedEvent>();

  ActiveApp: BaseApplication | null = null;

  /** Accessible label for the header logo button. */
  public get LogoAriaLabel(): string {
    return this.ActiveApp?.Name ? `${this.ActiveApp.Name} Home` : 'MemberJunction Home';
  }

  /**
   * Handles header logo click/keyboard activation. Emits cancelable {@link LogoClicked}, and
   * otherwise opens the active application's default nav item via `NavigationService.OpenNavItem`
   * with target kind `'logo'` so `BeforeNavigate$` emits once.
   */
  public async OnLogoClick(event: MouseEvent | Event): Promise<void> {
    const app = this.ActiveApp;
    const payload: LogoClickedEvent = {
      Cancel: false,
      AppId: app?.ID ?? null,
      OriginalEvent: event,
    };
    this.LogoClicked.emit(payload);
    if (payload.Cancel || !app) {
      return;
    }

    const navItems = await app.GetNavItems();
    const defaultNavItem = navItems.find(item => item.isDefault) ?? navItems[0];
    if (!defaultNavItem) {
      return;
    }

    this.navigationService.OpenNavItem(app.ID, defaultNavItem, app.GetColor(), undefined, 'logo');
  }

  /** True when the user is currently viewing the Notetaker Studio workspace tab (not a record tab or another app). */
  public get IsViewingNotetakerStudioTab(): boolean {
    if (this.IsViewingSystemTab) {
      return false;
    }
    const config = this.workspaceManager?.GetConfiguration?.();
    if (config?.activeTabId && Array.isArray(config.tabs)) {
      const activeTab = config.tabs.find((t) => t.id === config.activeTabId);
      if (activeTab) {
        return UUIDsEqual(activeTab.applicationId, NOTETAKER_APPLICATION_ID) && !IsRecordsRegionTab(activeTab.configuration);
      }
    }
    return Boolean(this.ActiveApp && UUIDsEqual(this.ActiveApp.ID, NOTETAKER_APPLICATION_ID));
  }

  /** Jumps directly back to the active Notetaker Studio tab (or switches to the Notetaker app) in 1 click. */
  public async OnJumpToNotetakerRecording(): Promise<void> {
    const config = this.workspaceManager?.GetConfiguration?.();
    const existingNotetakerTab = config?.tabs?.find(
      (t) => UUIDsEqual(t.applicationId, NOTETAKER_APPLICATION_ID) && !IsRecordsRegionTab(t.configuration),
    );
    if (existingNotetakerTab) {
      const navHandle = this.navigationService?.CancelPendingNavigation?.();
      const previousAppId = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp()?.ID : undefined;
      if (!this.ActiveApp || !UUIDsEqual(this.ActiveApp.ID, NOTETAKER_APPLICATION_ID)) {
        await this.appManager.SetActiveApp(NOTETAKER_APPLICATION_ID);
        const activeAfter = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null;
        if (
          navHandle?.IsStale() ||
          !this.appManager.GetAppById(NOTETAKER_APPLICATION_ID) ||
          (typeof this.appManager.GetActiveApp === 'function' && (!activeAfter || !UUIDsEqual(activeAfter.ID, NOTETAKER_APPLICATION_ID)))
        ) {
          return;
        }
      }
      if (!navHandle?.IsStale()) {
        const liveTab = typeof this.workspaceManager.GetTab === 'function'
          ? this.workspaceManager.GetTab(existingNotetakerTab.id)
          : this.workspaceManager.GetConfiguration()?.tabs?.find(t => t.id === existingNotetakerTab.id);
        if (liveTab && UUIDsEqual(liveTab.applicationId, NOTETAKER_APPLICATION_ID)) {
          this.workspaceManager.SetActiveTab(liveTab.id);
        } else if (previousAppId && !UUIDsEqual(previousAppId, NOTETAKER_APPLICATION_ID)) {
          await this.appManager.SetActiveApp(previousAppId);
        }
      }
      return;
    }
    await this.OnAppSwitch(NOTETAKER_APPLICATION_ID);
  }

  /** Optional singleton tracking an active live Meet LiveKit call across Explorer navigation. */
  private readonly meetActiveSession = inject(MeetActiveSessionService, { optional: true });

  /** True when the user is currently viewing the active MJ Meet call workspace tab. */
  public get IsViewingMeetCallTab(): boolean {
    if (this.IsViewingSystemTab) {
      return false;
    }
    const activeCall = this.meetActiveSession?.Current;
    const targetAppId = MEET_APPLICATION_ID;
    const config = this.workspaceManager?.GetConfiguration?.();
    if (config?.activeTabId && Array.isArray(config.tabs)) {
      const activeTab = config.tabs.find((t) => t.id === config.activeTabId);
      if (activeTab && activeCall) {
        const driverMatches = activeTab.configuration?.['driverClass'] === activeCall.SourceDriverClass;
        if (driverMatches) {
          return true;
        }
        return UUIDsEqual(activeTab.applicationId, targetAppId) && !IsRecordsRegionTab(activeTab.configuration);
      }
      if (activeTab) {
        return UUIDsEqual(activeTab.applicationId, targetAppId) && !IsRecordsRegionTab(activeTab.configuration);
      }
    }
    return Boolean(this.ActiveApp && UUIDsEqual(this.ActiveApp.ID, targetAppId));
  }

  /** Latest value of {@link MeetActiveSessionService.ImmersiveModeActive$}. */
  private meetImmersiveModeActive = false;
  /** Memo for {@link ChromeFlags} while immersive: the narrowed copy of one base flags object. */
  private immersiveChromeFlagsMemo: { Base: ShellChromeFlags; Narrowed: ShellChromeFlags } | null = null;

  /**
   * True while a live MJ Meet call is on screen in immersive mode: the call host asked for it AND the user is viewing the
   * call's tab. The shell then collapses its header and workspace tab strip and narrows `ChromeFlags.chatOverlay` so the
   * floating chat FAB stays out of the call. Minimizing to the picture-in-picture or switching tabs restores all three
   * while the call itself stays alive.
   */
  public get IsMeetImmersiveMode(): boolean {
    return Boolean(this.meetImmersiveModeActive && this.IsViewingMeetCallTab && this.IsViewingMeetCallSourceTab);
  }

  /**
   * True when the active tab is the very tab hosting the call: same driver class and, when the call names one, the same
   * nav item, or exactly the tab the call registered (`SourceTabId`) — so the Meet app's Library tab never collapses
   * the chrome for a call running in the Meetings tab.
   */
  public get IsViewingMeetCallSourceTab(): boolean {
    const activeCall = this.meetActiveSession?.Current;
    const config = this.workspaceManager?.GetConfiguration?.();
    if (!activeCall || !config?.activeTabId || !Array.isArray(config.tabs)) {
      return false;
    }
    if (activeCall.SourceTabId) {
      return config.activeTabId === activeCall.SourceTabId;
    }
    const activeTab = config.tabs.find((t) => t.id === config.activeTabId);
    if (!activeTab || activeTab.configuration?.['driverClass'] !== activeCall.SourceDriverClass) {
      return false;
    }
    const navItem = activeTab.configuration?.['navItemName'];
    return !activeCall.SourceNavItemName || !navItem || navItem === activeCall.SourceNavItemName;
  }

  /** Follows the Meet call host's immersive-mode flag and repaints the shell (and explorer-app above it) on change. */
  private subscribeMeetImmersiveMode(): void {
    const session = this.meetActiveSession;
    if (!session) {
      return;
    }
    this.subscriptions.push(
      session.ImmersiveModeActive$.subscribe((active) => {
        this.meetImmersiveModeActive = active;
        this.cdr.markForCheck();
      }),
    );
  }

  /**
   * The tab hosting the active call, most specific match first: the exact tab the call registered (`SourceTabId`),
   * then a tab with the call's driver class (and nav item, when both carry one), then any non-record Meet tab.
   */
  private findMeetCallTab(): WorkspaceTab | undefined {
    const activeCall = this.meetActiveSession?.Current;
    const tabs = (this.workspaceManager?.GetConfiguration?.()?.tabs ?? []).filter((t) => !IsRecordsRegionTab(t.configuration));
    const byId = activeCall?.SourceTabId ? tabs.find((t) => t.id === activeCall.SourceTabId) : undefined;
    if (byId) {
      return byId;
    }
    const byDriver = activeCall?.SourceDriverClass
      ? tabs.filter((t) => t.configuration?.['driverClass'] === activeCall.SourceDriverClass)
      : [];
    const navItem = activeCall?.SourceNavItemName;
    return (
      byDriver.find((t) => !navItem || t.configuration?.['navItemName'] === navItem) ??
      byDriver[0] ??
      tabs.find((t) => UUIDsEqual(t.applicationId, MEET_APPLICATION_ID))
    );
  }

  /** Switches directly back to the tab hosting the currently active MJ Meet call. */
  public async OnReturnToMeetCall(): Promise<void> {
    const existingTab = this.findMeetCallTab();
    if (existingTab) {
      const navHandle = this.navigationService?.CancelPendingNavigation?.();
      const previousAppId = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp()?.ID : undefined;
      if (!this.ActiveApp || !UUIDsEqual(this.ActiveApp.ID, existingTab.applicationId)) {
        await this.appManager.SetActiveApp(existingTab.applicationId);
        const activeAfter = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null;
        if (
          navHandle?.IsStale() ||
          !this.appManager.GetAppById(existingTab.applicationId) ||
          (typeof this.appManager.GetActiveApp === 'function' && (!activeAfter || !UUIDsEqual(activeAfter.ID, existingTab.applicationId)))
        ) {
          return;
        }
      }
      if (!navHandle?.IsStale()) {
        const liveTab = typeof this.workspaceManager.GetTab === 'function'
          ? this.workspaceManager.GetTab(existingTab.id)
          : this.workspaceManager.GetConfiguration()?.tabs?.find(t => t.id === existingTab.id);
        if (liveTab && UUIDsEqual(liveTab.applicationId, existingTab.applicationId)) {
          this.workspaceManager.SetActiveTab(liveTab.id);
          // A call minimized to the PiP from its own tab comes back on screen (immersive) too.
          await this.meetActiveSession?.ReturnToCall();
        } else if (previousAppId && !UUIDsEqual(previousAppId, existingTab.applicationId)) {
          await this.appManager.SetActiveApp(previousAppId);
        }
      }
      return;
    }
    await this.OnAppSwitch(MEET_APPLICATION_ID);
  }

  /** @deprecated Use {@link ActiveApp}. */
  get activeApp(): BaseApplication | null {
    return this.ActiveApp;
  }
  /** @deprecated Use {@link ActiveApp}. */
  set activeApp(value: BaseApplication | null) {
    this.ActiveApp = value;
  }
  private _loading = true;
  /**
   * Shell loading-screen flag, and the source of the Computer Use readiness
   * beacon. When it clears, the shell has finished loading the active route's
   * resource, so `data-mj-ready="true"` is published on `<html>`; raising it
   * again on navigation clears the beacon.
   *
   * The beacon lives in this setter rather than at the call sites because ~22
   * places assign `loading` — routing, resource load, app switch, error paths.
   * Publishing here means every one of them stays correct for free.
   */
  get Loading(): boolean {
    return this._loading;
  }
  set Loading(value: boolean) {
    this._loading = value;
    SetReadinessBeacon(!value);
  }

  /** @deprecated Use {@link Loading}. */
  get loading(): boolean {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  set loading(value: boolean) {
    this.Loading = value;
  }
  Initialized = false;

  /** @deprecated Use {@link Initialized}. */
  get initialized() {
    return this.Initialized;
  }
  /** @deprecated Use {@link Initialized}. */
  set initialized(value) {
    this.Initialized = value;
  }
  private waitingForFirstResource = false;
  TabBarVisible = true;

  /** @deprecated Use {@link TabBarVisible}. */
  get tabBarVisible() {
    return this.TabBarVisible;
  }
  /** @deprecated Use {@link TabBarVisible}. */
  set tabBarVisible(value) {
    this.TabBarVisible = value;
  } // Controlled by workspace manager

  /** The active application's top region, or null for the stock header. See BaseApplication.GetShellLayout. */
  public TopRegionType: Type<BaseAppShellRegion> | null = null;
  /** The active application's bottom region, or null for none. */
  public BottomRegionType: Type<BaseAppShellRegion> | null = null;
  /** True while the active application's shell layout hides the workspace tab strip. */
  public TabStripHidden = false;

  /** Discards a layout that resolved after a newer application switch started. */
  private shellLayoutGeneration = 0;
  /** Set by OnAppSwitch when the user triggered an app switch from header/switcher chrome. */
  private pendingChromeFocusMove = false;
  /** Application the currently mounted shell regions were resolved for (keeps context aligned during async switches). */
  private regionApp: BaseApplication | null = null;
  private regionNavState: AppShellNavState | null = null;
  private regionContext: AppShellContext | null = null;
  private regionInputs: Record<string, unknown> | null = null;

  /**
   * True when the deployment uses the records-as-tabs record-open style
   * (`Shell.RecordOpen.Style` != 'classic'): records open as native Golden
   * Layout tabs in the app the user is standing in, and the Records pill in
   * the nav is the global entry point (count + resume-last-viewed). The GL
   * tab header is the tab UI — native close/drag/pin apply to records too.
   */
  public get RecordTabsStyle(): boolean {
    return this.chromeFlags.recordOpenStyle === 'records';
  }
  UserMenuVisible = false;

  /** @deprecated Use {@link UserMenuVisible}. */
  get userMenuVisible() {
    return this.UserMenuVisible;
  }
  /** @deprecated Use {@link UserMenuVisible}. */
  set userMenuVisible(value) {
    this.UserMenuVisible = value;
  } // User avatar context menu
  MobileNavOpen = false;

  /** @deprecated Use {@link MobileNavOpen}. */
  get mobileNavOpen() {
    return this.MobileNavOpen;
  }
  /** @deprecated Use {@link MobileNavOpen}. */
  set mobileNavOpen(value) {
    this.MobileNavOpen = value;
  } // Mobile navigation drawer
  UnreadNotificationCount = 0;

  /** @deprecated Use {@link UnreadNotificationCount}. */
  get unreadNotificationCount() {
    return this.UnreadNotificationCount;
  }
  /** @deprecated Use {@link UnreadNotificationCount}. */
  set unreadNotificationCount(value) {
    this.UnreadNotificationCount = value;
  } // Notification badge count (unread notifications only — Decision A5)

  // Global Activity indicator (P3)
  ActivityItems: ActivityItem[] = [];

  /** @deprecated Use {@link ActivityItems}. */
  get activityItems(): ActivityItem[] {
    return this.ActivityItems;
  }
  /** @deprecated Use {@link ActivityItems}. */
  set activityItems(value: ActivityItem[]) {
    this.ActivityItems = value;
  }
  ActivityRunningCount = 0;

  /** @deprecated Use {@link ActivityRunningCount}. */
  get activityRunningCount() {
    return this.ActivityRunningCount;
  }
  /** @deprecated Use {@link ActivityRunningCount}. */
  set activityRunningCount(value) {
    this.ActivityRunningCount = value;
  }
  ActivityOpen = false;

  /** @deprecated Use {@link ActivityOpen}. */
  get activityOpen() {
    return this.ActivityOpen;
  }
  /** @deprecated Use {@link ActivityOpen}. */
  set activityOpen(value) {
    this.ActivityOpen = value;
  }
  IsViewingSystemTab = false;

  /** @deprecated Use {@link IsViewingSystemTab}. */
  get isViewingSystemTab() {
    return this.IsViewingSystemTab;
  }
  /** @deprecated Use {@link IsViewingSystemTab}. */
  set isViewingSystemTab(value) {
    this.IsViewingSystemTab = value;
  } // True when viewing a resource tab (not associated with a registered app)
  LoadingAppId: string | null = null;

  /** @deprecated Use {@link LoadingAppId}. */
  get loadingAppId(): string | null {
    return this.LoadingAppId;
  }
  /** @deprecated Use {@link LoadingAppId}. */
  set loadingAppId(value: string | null) {
    this.LoadingAppId = value;
  } // ID of app currently being loaded (for app switcher loading indicator)

  // Loading animation state
  private loadingMessageInterval: ReturnType<typeof setInterval> | null = null;
  private loadingMessageIndex = 0;
  private usedMessageIndices: number[] = [];
  private usedGradientIndices: number[] = [];
  private messageCycleCount = 0; // Track message cycles for color changes
  private activeTheme: LoadingTheme;
  private readonly messageIntervalMs = 2500; // 2.5 seconds per message
  private readonly colorChangeEveryNMessages = 2; // Change color every 2 messages (5 seconds)
  // All available animation types (used for random selection when theme doesn't specify)
  private readonly allAnimationTypes: LoadingAnimationType[] = ['pulse', 'spin', 'bounce', 'pulse-spin'];
  // Animation sequencing
  private animationSequence: AnimationStep[] = [];
  private currentAnimationIndex = 0;
  private animationSequenceTimeout: ReturnType<typeof setTimeout> | null = null;
  // Zero-grant no-access state
  public HasZeroApplicationGrants = false;
  public IsRefreshingAccess = false;
  public NoAccessRefreshError = '';

  // Loading recovery reset
  ShowResetOption = false;

  /** MemberJunction framework version, shown in the loading screen and About dialog. */
  public readonly MJVersion: string = PACKAGE_VERSION;
  private loadingResetTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly loadingResetDelayMs = 20_000; // 20 seconds before showing reset option
  CurrentLoadingText: string;

  /** @deprecated Use {@link CurrentLoadingText}. */
  get currentLoadingText(): string {
    return this.CurrentLoadingText;
  }
  /** @deprecated Use {@link CurrentLoadingText}. */
  set currentLoadingText(value: string) {
    this.CurrentLoadingText = value;
  }
  CurrentLoadingColor: string;

  /** @deprecated Use {@link CurrentLoadingColor}. */
  get currentLoadingColor(): string {
    return this.CurrentLoadingColor;
  }
  /** @deprecated Use {@link CurrentLoadingColor}. */
  set currentLoadingColor(value: string) {
    this.CurrentLoadingColor = value;
  }
  CurrentLoadingTextColor: string;

  /** @deprecated Use {@link CurrentLoadingTextColor}. */
  get currentLoadingTextColor(): string {
    return this.CurrentLoadingTextColor;
  }
  /** @deprecated Use {@link CurrentLoadingTextColor}. */
  set currentLoadingTextColor(value: string) {
    this.CurrentLoadingTextColor = value;
  }
  CurrentLoadingGradient: LogoGradient | null;

  /** @deprecated Use {@link CurrentLoadingGradient}. */
  get currentLoadingGradient(): LogoGradient | null {
    return this.CurrentLoadingGradient;
  }
  /** @deprecated Use {@link CurrentLoadingGradient}. */
  set currentLoadingGradient(value: LogoGradient | null) {
    this.CurrentLoadingGradient = value;
  }
  CurrentLoadingAnimation: 'pulse' | 'spin' | 'bounce' | 'pulse-spin' = 'pulse';

  /** @deprecated Use {@link CurrentLoadingAnimation}. */
  get currentLoadingAnimation(): 'pulse' | 'spin' | 'bounce' | 'pulse-spin' {
    return this.CurrentLoadingAnimation;
  }
  /** @deprecated Use {@link CurrentLoadingAnimation}. */
  set currentLoadingAnimation(value: 'pulse' | 'spin' | 'bounce' | 'pulse-spin') {
    this.CurrentLoadingAnimation = value;
  }

  // User avatar state
  UserImageURL = '';

  /** @deprecated Use {@link UserImageURL}. */
  get userImageURL() {
    return this.UserImageURL;
  }
  /** @deprecated Use {@link UserImageURL}. */
  set userImageURL(value) {
    this.UserImageURL = value;
  }
  UserIconClass: string | null = null;

  /** @deprecated Use {@link UserIconClass}. */
  get userIconClass(): string | null {
    return this.UserIconClass;
  }
  /** @deprecated Use {@link UserIconClass}. */
  set userIconClass(value: string | null) {
    this.UserIconClass = value;
  }
  userName = '';
  UserEmail = '';

  /** @deprecated Use {@link UserEmail}. */
  get userEmail() {
    return this.UserEmail;
  }
  /** @deprecated Use {@link UserEmail}. */
  set userEmail(value) {
    this.UserEmail = value;
  }
  private userEntity: MJUserEntity | null = null;

  // User menu plugin system
  private userMenu: BaseUserMenu | null = null;
  public UserMenuElements: UserMenuElement[] = [];

  /** @deprecated Use {@link UserMenuElements}. */
  public get userMenuElements(): UserMenuElement[] {
    return this.UserMenuElements;
  }
  /** @deprecated Use {@link UserMenuElements}. */
  public set userMenuElements(value: UserMenuElement[]) {
    this.UserMenuElements = value;
  }
  private destroy$ = new Subject<void>();

  // Pin progress overlay
  public PinProgressVisible = false;
  public PinProgressText = '';

  // Search state
  IsSearchOpen = false;

  /** @deprecated Use {@link IsSearchOpen}. */
  get isSearchOpen() {
    return this.IsSearchOpen;
  }
  /** @deprecated Use {@link IsSearchOpen}. */
  set isSearchOpen(value) {
    this.IsSearchOpen = value;
  }
  SearchableEntities: EntityInfo[] = [];

  /** @deprecated Use {@link SearchableEntities}. */
  get searchableEntities(): EntityInfo[] {
    return this.SearchableEntities;
  }
  /** @deprecated Use {@link SearchableEntities}. */
  set searchableEntities(value: EntityInfo[]) {
    this.SearchableEntities = value;
  }
  SelectedEntity: EntityInfo | null = null;

  /** @deprecated Use {@link SelectedEntity}. */
  get selectedEntity(): EntityInfo | null {
    return this.SelectedEntity;
  }
  /** @deprecated Use {@link SelectedEntity}. */
  set selectedEntity(value: EntityInfo | null) {
    this.SelectedEntity = value;
  }
  @ViewChild('searchInput') SearchInput!: ElementRef<HTMLInputElement>;

  /** @deprecated Use {@link SearchInput}. */
  get searchInput(): ElementRef<HTMLInputElement> {
    return this.SearchInput;
  }
  /** @deprecated Use {@link SearchInput}. */
  set searchInput(value: ElementRef<HTMLInputElement>) {
    this.SearchInput = value;
  }
  /** Mobile drawer + its toggle — used to return focus to the toggle when the drawer closes. */
  @ViewChild('mobileNavDrawer') MobileNavDrawer?: ElementRef<HTMLElement>;

  /** @deprecated Use {@link MobileNavDrawer}. */
  get mobileNavDrawer(): ElementRef<HTMLElement> | undefined {
    return this.MobileNavDrawer;
  }
  /** @deprecated Use {@link MobileNavDrawer}. */
  set mobileNavDrawer(value: ElementRef<HTMLElement> | undefined) {
    this.MobileNavDrawer = value;
  }
  @ViewChild('mobileNavToggle') MobileNavToggle?: ElementRef<HTMLButtonElement>;

  /** @deprecated Use {@link MobileNavToggle}. */
  get mobileNavToggle(): ElementRef<HTMLButtonElement> | undefined {
    return this.MobileNavToggle;
  }
  /** @deprecated Use {@link MobileNavToggle}. */
  set mobileNavToggle(value: ElementRef<HTMLButtonElement> | undefined) {
    this.MobileNavToggle = value;
  }

  // Legacy universal search overlay (omnibar-off MOBILE path) — opened by the
  // mobile search icon or Ctrl/Cmd+K when the inline composite isn't visible.
  // Desktop omnibar-off uses the inline header composite instead.
  LegacySearchOpen = false;

  // Instance configuration feature flags — all resolved through the single
  // memoized `chromeFlags` accessor below (see ShellChromeFlags) so Angular's
  // change detection reads a cached field instead of hitting the engine per pass.
  private _chromeFlags: ShellChromeFlags | null = null;
  /**
   * The host's chrome policy (see {@link BaseShellChromePolicy}) — the identity unless a host
   * registered a subclass. Consulted on every resolve; its `Changed` drops the cache.
   */
  private readonly chromePolicy: BaseShellChromePolicy =
      MJGlobal.Instance.ClassFactory.CreateInstance<BaseShellChromePolicy>(BaseShellChromePolicy) ?? new BaseShellChromePolicy();

  /**
   * Resolve the instance-config chrome flags once and cache them. Computed live
   * from the fail-open defaults until InstanceConfigEngine has loaded, then frozen
   * on the first post-load read — so the pre-load defaults are never cached over
   * the real values, and every steady-state read is a plain field access.
   *
   * Instance Config is the ceiling; the host's chrome policy may narrow it per user
   * (see {@link BaseShellChromePolicy}). The cache is dropped when the policy fires
   * `Changed`, so an organization or plan switch repaints the chrome.
   */
  private get chromeFlags(): ShellChromeFlags {
      if (this._chromeFlags) {
          return this._chromeFlags;
      }
      const engine = InstanceConfigEngine.Instance;
      const rawStyle = engine.Get('Shell.AppSwitcher.Style');
      const baseline: ShellChromeFlags = {
          searchBar: engine.GetBoolean('Shell.SearchBar.Enabled', true),
          searchPreview: engine.GetBoolean('Shell.SearchBar.EnablePreview', true),
          notifications: engine.GetBoolean('Shell.Notifications.Enabled', true),
          appSwitcher: engine.GetBoolean('Shell.AppSwitcher.Enabled', true),
          // 'launcher' | 'compact' | 'auto' — invalid/absent values fall back
          // to 'auto' (compact under a handful of apps, launcher otherwise)
          appSwitcherStyle: rawStyle === 'launcher' || rawStyle === 'compact' ? rawStyle : 'auto',
          // No Instance Config key: each application opts in with its TopNavLocation.
          navBarApps: true,
          appNav: engine.GetBoolean('Shell.AppNav.Enabled', true),
          // The same key explorer-app read directly before the overlay went through the policy;
          // explorer-app now reads the resolved bit from ChromeFlags.
          chatOverlay: engine.GetBoolean('Shell.ChatOverlay.Enabled', true),
          activity: true,
          mobileNavActions: true,
          tabStrip: true,
          appConfigure: true,
          shiftClickOpensNewTab: true,
          // Resolved (and pushed to collaborators) in resolveRecordOpenStyle()
          // during initializeShell — NEVER as a getter side effect; getters
          // run at change detection's whim and startup correctness must not
          // depend on when a template happens to be evaluated.
          recordOpenStyle: this.resolvedRecordOpenStyle,
      };
      const hostScoped = ApplyShellChromePolicy(baseline, this.chromePolicy);
      const flags = ApplyShellChromeVisibilityToFlags(hostScoped, this.getPolicyVisibility());
      if (engine.Loaded && (!this.shellChromePolicyService || UserInfoEngine.Instance.Loaded || Boolean(UserInfoEngine.Instance.LoadedForUserId))) {
          this._chromeFlags = flags;
      }
      return flags;
  }

  /**
   * Resolves current shell chrome visibility from `ShellChromePolicyService`, falling back
   * safely to unrestricted visibility when constructed outside Angular DI in unit test harnesses.
   */
  private getPolicyVisibility(): ShellChromeVisibility {
      if (!this.shellChromePolicyService) {
          return UNRESTRICTED_SHELL_CHROME_VISIBILITY;
      }
      let providerForPolicy: ShellComponent['ProviderToUse'] | null = null;
      try {
          providerForPolicy = this.ProviderToUse ?? null;
      } catch {
          providerForPolicy = null;
      }
      const restrictedAppId = this.authBase?.GetSessionScope?.()?.restrictedToApplicationId ?? null;
      return this.shellChromePolicyService.GetVisibility({
          provider: providerForPolicy,
          sessionRestrictedToApplicationId: restrictedAppId,
      });
  }

  /**
   * The resolved chrome, for collaborators outside the shell. explorer-app reads `chatOverlay`
   * from here (through its view query on this component) so the overlay follows the host's
   * chrome policy with ONE policy instance and ONE `Changed`; the memoization above makes a
   * read from a parent's change detection a field access. Read-only on purpose: this IS the
   * memo, and a consumer writing to it would poison the shell's own chrome.
   */
  public get ChromeFlags(): Readonly<ShellChromeFlags> {
      const base = this.chromeFlags;
      return this.IsMeetImmersiveMode ? this.narrowChromeForMeetImmersive(base) : base;
  }

  /**
   * The chrome for an on-screen immersive Meet call: the floating chat FAB (`chatOverlay`) is suppressed. Memoized per
   * base flags object so repeated change-detection reads return the same reference.
   */
  private narrowChromeForMeetImmersive(base: ShellChromeFlags): ShellChromeFlags {
      if (!base.chatOverlay) {
          return base;
      }
      if (this.immersiveChromeFlagsMemo?.Base !== base) {
          this.immersiveChromeFlagsMemo = { Base: base, Narrowed: { ...base, chatOverlay: false } };
      }
      return this.immersiveChromeFlagsMemo.Narrowed;
  }

  /** Invalidates cached chrome flags and keeps `NavigationService.ShiftClickOpensNewTab` in sync. */
  private invalidateChromeFlags(): void {
      this._chromeFlags = null;
      this.syncShiftClickOpensNewTab();
  }

  /** The policy's answer may have changed: forget the cached flags and repaint. */
  private onChromePolicyChanged(): void {
      this.invalidateChromeFlags();
      if (this.userMenu) {
          this.userMenu.UpdateContext({
              showAdminMenuItems: this.ShowAdminMenuItems
          });
          this.refreshMenuElements();
      }
      this.cdr.markForCheck();
  }

  /** Pushes the resolved `shiftClickOpensNewTab` chrome flag onto `NavigationService`. */
  private syncShiftClickOpensNewTab(): void {
      if (this.navigationService) {
          this.navigationService.ShiftClickOpensNewTab = this.chromeFlags.shiftClickOpensNewTab;
      }
  }

  /** The record-open style resolved at startup ('records' until resolved) */
  private resolvedRecordOpenStyle: RecordOpenStyle = 'records';

  /**
   * When the current url became current.
   *
   * It exists so a url sync can tell whether it is reacting to something OLDER than the active tab.
   * Without it the only available answer was Date.now(), which is newer than everything and so can
   * never lose -- the bug this was added for.
   *
   * SEEDED AT CONSTRUCTION, AND UPDATED ON EVERY NavigationEnd THIS COMPONENT SEES — which is not
   * quite every NavigationEnd, and the difference is worth stating because an earlier version of this
   * comment claimed otherwise. On a deep link `ngOnInit` starts `InitializeShell` FROM the first
   * NavigationEnd, and the subscriber that maintains this field is created later, inside that method.
   * So the first navigation is never stamped, and the startup sync at the end of `InitializeShell`
   * compares against construction time instead.
   *
   * That is harmless where it has been looked at: by the time the startup sync runs, the tab the url
   * matches is the active tab, so the guard is not reached. It is recorded rather than fixed because
   * the construction seed and the first navigation are milliseconds apart, and because a reader who
   * trusts the old wording would mis-reason about the startup path.
   */
  private lastNavigationAt = Date.now();

  /**
   * Resolve `Shell.RecordOpen.Style` from instance config and push it to the
   * two collaborators that partition tabs by it: the ng-shared style module
   * (NavigationService forks record opens on it) and the workspace manager's
   * main-layout filter (record tabs must never count toward — or be consumed
   * by — main-layout semantics). Called ONCE from initializeShell, after the
   * InstanceConfigEngine load attempt and BEFORE workspace initialization.
   */
  private resolveRecordOpenStyle(): void {
      const raw = InstanceConfigEngine.Instance.Get('Shell.RecordOpen.Style');
      // Case/whitespace-insensitive: this compare is the ONLY opt-out for a
      // default-behavior flip — an admin typing 'Classic' or 'classic ' must
      // not silently get records anyway (GetBoolean parses insensitively;
      // this value deserves the same tolerance).
      this.resolvedRecordOpenStyle = raw?.trim().toLowerCase() === 'classic' ? 'classic' : 'records';
      SetRecordOpenStyle(this.resolvedRecordOpenStyle);
      // Region membership, not record identity: a record DOCKED to the
      // workspace ("Move to Workspace") is a main-layout tab.
      this.workspaceManager.MainLayoutTabFilter = this.resolvedRecordOpenStyle === 'records'
        ? (tab) => !IsRecordsRegionTab(tab.configuration)
        : null;
      // But NO record tab — docked included — may be consumed as the
      // replaceable nav temp tab: the next nav click must never silently
      // destroy an open record.
      this.workspaceManager.TempTabConsumptionFilter = this.resolvedRecordOpenStyle === 'records'
        ? (tab) => !IsRecordsTabConfiguration(tab.configuration)
        : null;
      // The records region's OWN temp-tab pool (TabRequest.TempScope 'records').
      // Region membership again, not record identity, so a record docked to the
      // workspace is in neither pool: "Move to Workspace" takes a record out of
      // preview replacement, which is the point of docking it.
      // A tab whose form enters edit mode is PROMOTED — pinned by
      // TabContainerComponent.PromoteRecordTabOnEdit — and so leaves this pool
      // permanently (VS Code's promote-on-modify). The IsRecordTabEditing read
      // below is the fallback for resources that report IsEditing() without
      // raising ResourceEditModeChangedEvent: such a tab still leaves the pool
      // while editing, though only transiently (#4345).
      this.workspaceManager.RecordsRegionTabFilter = this.resolvedRecordOpenStyle === 'records'
        ? (tab) => IsRecordsRegionTab(tab.configuration) && !this.TabContainerRef?.IsRecordTabEditing(tab.id)
        : null;
  }

  get ShowSearchBar(): boolean {
      return this.chromeFlags.searchBar;
  }
  /** Instance Config gate for the notification bell + unread badge (desktop and mobile). */
  get ShowNotifications(): boolean {
      return this.chromeFlags.notifications;
  }
  /** Instance Config gate for the app switcher (also the add/configure-apps entry point). */
  get ShowAppSwitcher(): boolean {
      return this.chromeFlags.appSwitcher;
  }
  /** Instance Config presentation style for the app switcher (launcher/compact/auto). */
  get AppSwitcherStyle(): AppSwitcherStyle {
      return this.chromeFlags.appSwitcherStyle;
  }
  /**
   * Gate for the header app buttons (apps placed by `TopNavLocation`). Independent of
   * {@link ShowAppSwitcher}: a host policy may hide the switcher and keep these.
   */
  get ShowNavBarApps(): boolean {
      return this.chromeFlags.navBarApps;
  }
  /** Instance Config gate for the app navigation strip (desktop and the mobile drawer). */
  get ShowAppNav(): boolean {
      return this.chromeFlags.appNav;
  }
  /** Chrome-policy gate for the global Activity indicator in the header. */
  get ShowActivity(): boolean {
      return this.chromeFlags.activity;
  }
  /** Chrome-policy gate for the mobile navigation drawer footer action buttons. */
  get ShowMobileNavActions(): boolean {
      return this.chromeFlags.mobileNavActions;
  }
  /** Chrome-policy gate for the main workspace tab strip. */
  get ShowTabStrip(): boolean {
      return this.chromeFlags.tabStrip;
  }
  /** Chrome-policy gate for the "Configure…" button inside the app switcher launcher. */
  get ShowAppConfigure(): boolean {
      return this.chromeFlags.appConfigure;
  }
  get ShowSearchPreview(): boolean {
      return this.chromeFlags.searchPreview;
  }
  /** Visibility gate for administrative and workspace-management user menu items. */
  public get ShowAdminMenuItems(): boolean {
      return this.getPolicyVisibility().showAdminMenuItems;
  }
  /** True when the authenticated session resolves to a restricted participant profile. */
  public get IsRestrictedParticipant(): boolean {
      return this.getPolicyVisibility().isRestrictedParticipant;
  }
  /** Command palette is only mounted when either global search or app switching is enabled. */
  public get ShowCommandPalette(): boolean {
      return this.ShowSearchBar || this.ShowAppSwitcher;
  }
  /** Template visibility predicate for user menu items under `@if`/`@for` control flow. */
  public IsUserMenuItemVisible(item: UserMenuItem): boolean {
      return this.ShowAdminMenuItems || (!item.adminOnly && !item.developerOnly);
  }
  /**
   * Returns visible user-menu elements with leading, trailing, and consecutive
   * `UserMenuDivider` entries stripped so hidden item groups never leave orphan dividers.
   */
  public GetVisibleUserMenuElements(): UserMenuElement[] {
      const elements = this.UserMenuElements ?? [];
      const result: UserMenuElement[] = [];
      for (const element of elements) {
          if (isUserMenuDivider(element)) {
              if (result.length > 0 && !isUserMenuDivider(result[result.length - 1])) {
                  result.push(element);
              }
              continue;
          }
          if (this.IsUserMenuItemVisible(element)) {
              result.push(element);
          }
      }
      if (result.length > 0 && isUserMenuDivider(result[result.length - 1])) {
          result.pop();
      }
      return result;
  }
  /**
   * Two-layer gate for the unified Ctrl+K command palette (omnibar):
   * the 'Shell.Omnibar.Enabled' Instance Config row is the master AVAILABILITY
   * switch (default TRUE; false = legacy trio for everyone), and each user
   * opts in personally via My Profile → Command Palette (a UserInfoEngine
   * setting, so the choice follows them across devices). ON = the header shows
   * the palette affordance and Ctrl+K / Ctrl+/ open the palette; OFF = the
   * legacy trio (search composite + app command palette + search popup) behaves
   * exactly as before. Both reads are synchronous cache hits.
   */
  get UseOmnibar(): boolean {
      return IsOmnibarEnabledForUser();
  }

  /** Platform-correct summon-shortcut label ('⌘K' on Mac, 'Ctrl+K' elsewhere). */
  get OmnibarShortcutLabel(): string {
      return GetOmnibarShortcutLabel();
  }

  /**
   * Whether the legacy search surfaces advertise the omnibar: the instance makes
   * it available, the user hasn't opted in yet, and they haven't dismissed the
   * promo. Fail-closed (never advertise during boot / permission constraints).
   */
  get ShowOmnibarPromo(): boolean {
      try {
          return IsOmnibarAvailable()
              && !IsOmnibarEnabledForUser()
              && UserInfoEngine.Instance.GetSetting(OMNIBAR_PROMO_DISMISSED_KEY) !== 'true';
      } catch {
          return false;
      }
  }

  /** Promo copy shown in the legacy search surfaces. */
  readonly OmnibarPromoText = 'Try the new command palette — search, jump to records, switch apps, and message agents from one box.';

  /**
   * Promo accepted: opt the user in (same UserInfoEngine setting as the My
   * Profile toggle, so it follows them across devices), then open the palette
   * pre-seeded with whatever they were just searching — same query, new
   * surface, immediate demonstration.
   */
  OnOmnibarPromoAccepted(query: string): void {
      // Demonstration first, persistence second: close the legacy surface and open
      // the palette with the carried query IMMEDIATELY (the palette element renders
      // unconditionally, so it doesn't need the setting to have landed). Awaiting
      // the server write first read as a dead click on slow links.
      this.LegacySearchOpen = false;
      this.cdr.detectChanges();
      this.OpenOmnibar(query?.trim() ?? '');
      void UserInfoEngine.Instance.SetSetting(OMNIBAR_USER_SETTING_KEY, 'true').then((saved) => {
          if (!saved) {
              LogError('Omnibar promo opt-in failed to persist — palette will open for this session only');
          }
      });
  }

  /** Promo dismissed: persist server-side so it never shows again, on any device. */
  OnOmnibarPromoDismissed(): void {
      UserInfoEngine.Instance.SetSettingDebounced(OMNIBAR_PROMO_DISMISSED_KEY, 'true');
  }

  /** Palette footer gear → My Profile (where the Command Palette section lives). */
  OnPaletteSettingsRequested(): void {
      this.profileDialogService.open(this.viewContainerRef, {
          avatarUrl: this.UserImageURL || null,
          avatarIconClass: this.UserIconClass || null
      });
  }

  @ViewChild('omnibarPalette') OmnibarPalette?: { Open(initialQuery?: string): void };

  /** @deprecated Use {@link OmnibarPalette}. */
  get omnibarPalette(): { Open(initialQuery?: string): void } | undefined {
    return this.OmnibarPalette;
  }
  /** @deprecated Use {@link OmnibarPalette}. */
  set omnibarPalette(value: { Open(initialQuery?: string): void } | undefined) {
    this.OmnibarPalette = value;
  }

  /** Legacy inline search composite (omnibar-off desktop). Structural typing keeps
      the shell decoupled from the ng-search component class. */
  @ViewChild('shellSearchComposite') ShellSearchComposite: {
    Focus?(): void;
    MinRelevancePercent?: number;
    SelectedScopeIDs?: string[];
  } | undefined;

  /** @deprecated Use {@link ShellSearchComposite}. */
  get shellSearchComposite(): {
    Focus?(): void;
    MinRelevancePercent?: number;
    SelectedScopeIDs?: string[];
  } | undefined {
    return this.ShellSearchComposite;
  }
  /** @deprecated Use {@link ShellSearchComposite}. */
  set shellSearchComposite(value: {
    Focus?(): void;
    MinRelevancePercent?: number;
    SelectedScopeIDs?: string[];
  } | undefined) {
    this.ShellSearchComposite = value;
  }

  /** Header affordance click → open the palette. */
  OpenOmnibar(initialQuery = ''): void {
      if (!this.ShowSearchBar) {
          return;
      }
      this.OmnibarPalette?.Open(initialQuery);
  }

  // Tab container reference for thumbnail capture
  @ViewChild(TabContainerComponent) TabContainerRef!: TabContainerComponent;

  /** @deprecated Use {@link TabContainerRef}. */
  get tabContainerRef(): TabContainerComponent {
    return this.TabContainerRef;
  }
  /** @deprecated Use {@link TabContainerRef}. */
  set tabContainerRef(value: TabContainerComponent) {
    this.TabContainerRef = value;
  }

  // App access dialog
  @ViewChild('appAccessDialog') AppAccessDialog!: AppAccessDialogComponent;

  /** @deprecated Use {@link AppAccessDialog}. */
  get appAccessDialog(): AppAccessDialogComponent {
    return this.AppAccessDialog;
  }
  /** @deprecated Use {@link AppAccessDialog}. */
  set appAccessDialog(value: AppAccessDialogComponent) {
    this.AppAccessDialog = value;
  }
  private pendingAppPath: string | null = null; // Store the app path we tried to access
  /** The whole link behind {@link pendingAppPath}, reopened once the user has added or enabled the app. */
  private pendingAppUrl: string | null = null;

  /**
   * Nav Bar apps positioned to the left of the app switcher.
   * Backing field recomputed only when the active app or nav-app list changes
   * (see {@link recomputeNavBarApps}) — NOT on every change-detection cycle, since
   * this is bound directly in the shell nav template's @for/@if. Filters out apps
   * that have HideNavBarIconWhenActive=true and are currently active.
   */
  public LeftOfSwitcherApps: BaseApplication[] = [];

  /** @deprecated Use {@link LeftOfSwitcherApps}. */
  public get leftOfSwitcherApps(): BaseApplication[] {
    return this.LeftOfSwitcherApps;
  }
  /** @deprecated Use {@link LeftOfSwitcherApps}. */
  public set leftOfSwitcherApps(value: BaseApplication[]) {
    this.LeftOfSwitcherApps = value;
  }

  /**
   * Nav Bar apps positioned to the left of the user menu.
   * Backing field recomputed only when the active app or nav-app list changes
   * (see {@link recomputeNavBarApps}). Filters out apps that have
   * HideNavBarIconWhenActive=true and are currently active.
   */
  public LeftOfUserMenuApps: BaseApplication[] = [];

  /** @deprecated Use {@link LeftOfUserMenuApps}. */
  public get leftOfUserMenuApps(): BaseApplication[] {
    return this.LeftOfUserMenuApps;
  }
  /** @deprecated Use {@link LeftOfUserMenuApps}. */
  public set leftOfUserMenuApps(value: BaseApplication[]) {
    this.LeftOfUserMenuApps = value;
  }

  /**
   * Recompute the precomputed nav-bar app arrays. Called only when the active app
   * changes or the underlying nav-app list (re)loads — keeping the filtered arrays
   * (and their per-app UUIDsEqual checks) out of the per-CD-cycle hot path.
   */
  private recomputeNavBarApps(): void {
    this.LeftOfSwitcherApps = this.appManager.GetNavBarApps('Left of App Switcher')
      .filter(app => !(app.HideNavBarIconWhenActive && UUIDsEqual(app.ID, this.ActiveApp?.ID)));
    this.LeftOfUserMenuApps = this.appManager.GetNavBarApps('Left of User Menu')
      .filter(app => !(app.HideNavBarIconWhenActive && UUIDsEqual(app.ID, this.ActiveApp?.ID)));
  }

  private readonly browserLocation = inject(Location);
  /** Warms the React runtime (CDN scripts) after login; see InitializeShell(). Field-injected so the constructor signature is unchanged. */
  private reactAdapter = inject(AngularAdapterService);
  private diagnosticsService = inject(MJDiagnosticsService, { optional: true });
  private readonly shellChromePolicyService = inject(ShellChromePolicyService, { optional: true });
  private readonly tourHost = inject(ExplorerTourHost, { optional: true });
  @ViewChild('tourHostCmp') private tourHostComponent?: MJTourHostComponent;
  private readonly impersonationService = inject(MJUserImpersonationService, { optional: true });
  private readonly sharedService = inject(SharedService, { optional: true });
  private readonly lazyModuleRegistry = inject(LazyModuleRegistry, { optional: true });
  private readonly osNotificationService = inject(OSNotificationService, { optional: true });
  private readonly desktopShell = inject(DesktopShellIntegrationService, { optional: true });
  private readonly desktopCompanionSync = inject(DesktopCompanionSyncService, { optional: true });
  private readonly desktopCompanionUser$ = new BehaviorSubject<DesktopCompanionUserInfo>({ DisplayName: null });
  private readonly recentlyClosedDesktopTabs: WorkspaceTab[] = [];
  private lastDesktopNavDispatch: { Key: string; Channel: 'deep-link' | 'main-navigate'; TimestampMs: number } | null = null;
  public DiagnosticDialogOpen = false;
  public DesktopUpdateReadyVersion: string | null = null;
  public DesktopUpdateApplying = false;

  /** True when Explorer is running inside the MemberJunction Desktop Electron shell. */
  public get IsDesktopHost(): boolean {
    return this.desktopShell?.IsDesktopHost ?? false;
  }

  /** Active Electron OS platform (`darwin`, `win32`, `linux`) or `null` in standard web browsers. */
  public get DesktopPlatform(): DesktopBridgePlatform | null {
    return this.desktopShell?.DesktopPlatform ?? null;
  }

  /** True when this Explorer window is a frameless torn-off tab (`?mjWindowMode=tearoff`). */
  public get IsTearOffWindow(): boolean {
    return this.desktopShell?.IsTearOffWindow ?? false;
  }

  /** Horizontal titlebar insets (px) reserved for native Electron window controls. */
  public get DesktopTitleBarInsets(): DesktopTitleBarInsets {
    return this.desktopShell?.GetTitleBarInsets() ?? ZERO_DESKTOP_TITLEBAR_INSETS;
  }

  /** Flushes pending workspace state and applies the downloaded desktop update. */
  public async OnDesktopUpdateRestartClick(): Promise<void> {
    if (!this.IsDesktopHost || !this.desktopShell || this.DesktopUpdateApplying) {
      return;
    }
    this.DesktopUpdateApplying = true;
    this.cdr.markForCheck();
    try {
      if (typeof this.workspaceManager?.FlushPendingSave === 'function') {
        await this.workspaceManager.FlushPendingSave();
      }
      const applied = await this.desktopShell.ApplyUpdate();
      if (!applied) {
        this.DesktopUpdateApplying = false;
        this.cdr.markForCheck();
      }
    } catch (error) {
      LogError(error);
      this.DesktopUpdateApplying = false;
      this.cdr.markForCheck();
    }
  }

  // Guided Tours & Help launcher state
  public ToursMenuOpen = false;
  public ToursLoading = false;
  public ActiveTourView: TourSessionView | null = null;
  public SuggestedTours: Array<{
    Tour: TourDefinition;
    RecommendedPrerequisites?: string[];
    Completed?: boolean;
    InProgress?: boolean;
  }> = [];
  public AllAppTourGroups: ExplorerAppTourGroup[] = [];
  public ToursPopoverTab: 'screen' | 'all' | 'paths' = 'screen';
  public LauncherLearningPaths: ExplorerLearningPathSummary[] = [];
  public ExpandedLearningPathIds = new Set<string>();
  public TourPrefs: TourPreferences = { ...DEFAULT_TOUR_PREFERENCES };
  public TourPrefsLoaded = false;
  private tourPrefsUserId = '';
  public readonly TourGuideModeOptions: TourSessionGuideMode[] = ['Visual', 'Chat', 'Voice'];
  public TourVoiceGuideAvailable = false;
  public TourVoiceGuideActive = false;
  public TourVoiceGuideConnecting = false;
  public PendingTourOffer: TourPendingOffer | null = null;

  public get TourVoiceAgentName(): string {
    return this.tourHost?.TourVoiceAgentName ?? 'Sage';
  }

  constructor(
    private appManager: ApplicationManager,
    private workspaceManager: WorkspaceStateManager,
    private layoutManager: GoldenLayoutManager,
    private tabService: TabService,
    private navigationService: NavigationService,
    private route: ActivatedRoute,
    private router: Router,
    private authBase: MJAuthBase,
    private cdr: ChangeDetectorRef,
    private userAvatarService: UserAvatarService,
    private userSharingCenterDialogService: UserSharingCenterDialogService,
    private aboutDialogService: AboutDialogService,
    private profileDialogService: ProfileDialogService,
    private viewContainerRef: ViewContainerRef,
    private titleService: TitleService,
    public DeveloperModeService: DeveloperModeService,
    private startupValidationService: StartupValidationService,
    private commandPaletteService: CommandPaletteService,
    private themeService: ThemeService,
    private homePinService: HomeAppPinService,
    private fileOpenService: FileOpenService,
    private feedbackDialogService: FeedbackDialogService,
    private feedbackService: FeedbackService,
    private activityService: ActivityService
  ) {
    super();

    // Thread the active provider into the bootstrap services that need provider
    // context. They each fall back to Metadata.Provider when no explicit provider
    // is set, so this is a no-op for single-provider apps but enables correct
    // behavior in multi-provider setups.
    const providerForServices = this.ProviderToUse;
    this.appManager.Provider = providerForServices;
    this.workspaceManager.Provider = providerForServices;
    this.DeveloperModeService.Provider = providerForServices;
    this.startupValidationService.Provider = providerForServices;
    this.tourHost?.SetProvider(providerForServices);
    if (SharedService.Instance) SharedService.Instance.Provider = providerForServices;

    // Initialize theme immediately so loading UI shows correct colors from the start
    this.activeTheme = getActiveTheme();

    // Initialize animation based on theme configuration
    this.initializeAnimationFromTheme();

    // Set first message
    this.CurrentLoadingText = this.activeTheme.Messages[0];

    if (this.activeTheme.StaticColors) {
      // Standard theme: keep MJ blue, no gradient
      this.CurrentLoadingColor = this.activeTheme.Colors[0];
      this.CurrentLoadingTextColor = '#757575'; // Default gray text
      this.CurrentLoadingGradient = null;
    } else {
      // Themed period: use theme colors and first gradient from the start
      this.CurrentLoadingColor = this.activeTheme.Colors[0];
      this.CurrentLoadingTextColor = this.activeTheme.Colors[0];

      // Set initial gradient if theme has gradients
      if (this.activeTheme.Gradients && this.activeTheme.Gradients.length > 0) {
        this.CurrentLoadingGradient = this.activeTheme.Gradients[0];
      } else {
        this.CurrentLoadingGradient = null;
      }
    }
  }

  /** @deprecated Use {@link DeveloperModeService}. */
  public get developerModeService(): DeveloperModeService {
    return this.DeveloperModeService;
  }
  /** @deprecated Use {@link DeveloperModeService}. */
  public set developerModeService(value: DeveloperModeService) {
    this.DeveloperModeService = value;
  }

  /** Adds each finished navigation to the diagnostics breadcrumb trail. */
  private subscribeRouteBreadcrumbs(): void {
    const diagnostics = this.diagnosticsService;
    if (!diagnostics) {
      return;
    }
    this.subscriptions.push(
      this.router.events
        .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
        .subscribe((event) => diagnostics.RecordRouteBreadcrumb(event.urlAfterRedirects || event.url))
    );
  }

  async ngOnInit(): Promise<void> {
    this.subscribeMeetImmersiveMode();
    this.initializeDesktopHostIntegration();
    try {
      this.diagnosticsService?.Initialize();
      this.subscribeRouteBreadcrumbs();
      let loggedIn = false;
      let shellInitialized = false;
      const initShellOnce = async (): Promise<void> => {
        if (shellInitialized) {
          return;
        }
        shellInitialized = true;
        this.initialNavigationComplete = true;
        await this.InitializeShell();
      };

      // Subscribe to router settlement events (NavigationEnd, NavigationError on unmatched routes,
      // or NavigationCancel) before LoggedIn fires so we never miss a navigation that settled early
      // or hang forever when a bad URL triggers NavigationError and resets to '/'.
      this.subscriptions.push(
        this.router.events.pipe(
          filter(
            (event): event is NavigationEnd | NavigationError | NavigationCancel =>
              event instanceof NavigationEnd ||
              event instanceof NavigationError ||
              event instanceof NavigationCancel
          ),
          filter(() => !this.initialNavigationComplete)
        ).subscribe(async () => {
          this.initialNavigationComplete = true;
          if (loggedIn) {
            await initShellOnce();
          }
        })
      );

      MJGlobal.Instance.GetEventListener(true).subscribe(async (loginEvent) => {
        if (loginEvent.event === MJEventType.LoggedIn) {
          loggedIn = true;
          if (this.authBase.initialPath === "/" || this.initialNavigationComplete) {
            // Base route or initial router navigation already settled
            await initShellOnce();
          }
        }
      });

    } catch (error) {
      this.Loading = false;
    }
  }

  async InitializeShell(): Promise<void> {
    // Start the loading animation with cycling messages
    this.startLoadingAnimation();

    // Initialize application manager (subscribes to LoggedIn event)
    this.appManager.Initialize();

    await StartupManager.Instance.Startup();

    // Initialize instance configuration for feature flags
    await InstanceConfigEngine.Instance.Config(false).catch(() => {
        LogStatus('InstanceConfigEngine initialization skipped (not critical)');
    });

    // The browser has no process environment, so Instance Config is where an administrator turns
    // metadata form contributions off. Applied here, before workspace initialization opens a form.
    InteractiveFormsEngine.ApplyInstanceConfiguration(InstanceConfigEngine.Instance);

    // Re-apply org-level application visibility (e.g. Notetaker.Enabled) once InstanceConfigEngine has loaded.
    if (typeof this.appManager?.ApplyInstanceConfiguration === 'function') {
      this.appManager.ApplyInstanceConfiguration();
    }

    // Resolve the record-open style EAGERLY, before workspace initialization.
    // The first workspace configuration emission fires synchronously inside
    // Initialize() below, and everything that partitions tabs between the
    // main layout and the records region reads this style. Resolving it
    // lazily (e.g. in a getter evaluated by change detection) leaves a
    // startup window where a 'classic' deployment runs records-style —
    // wiping saved main layouts on every boot and potentially hiding the
    // main region permanently. This MUST happen here, awaited, first.
    this.resolveRecordOpenStyle();
    this.syncShiftClickOpensNewTab();

    // Get current user
    const md = this.ProviderToUse;
    const user = md.CurrentUser;
    if (!user) {
      throw new Error('No current user found');
    }

    // Diagnostics capture runs in memory until this status arrives; a status with capture off stops it
    void this.diagnosticsService?.LoadServerStatus();

    if (this.tourHost) {
      this.tourHost.SetProvider(md);
      this.syncShellTourPrefsState(this.tourHost.GetPreferences());
      this.TourVoiceGuideAvailable = this.tourHost.IsVoiceGuideAvailable;
      this.subscriptions.push(
        this.tourHost.Preferences$.pipe(takeUntil(this.destroy$)).subscribe((prefs) => {
          this.syncShellTourPrefsState(prefs);
          this.cdr.markForCheck();
        }),
        this.tourHost.ActiveSessionView$.pipe(takeUntil(this.destroy$)).subscribe((view) => {
          this.ActiveTourView = view;
          this.TourVoiceGuideAvailable = this.tourHost?.IsVoiceGuideAvailable ?? false;
          this.cdr.markForCheck();
        }),
        this.tourHost.VoiceGuideActive$.pipe(takeUntil(this.destroy$)).subscribe((active) => {
          this.TourVoiceGuideActive = active;
          this.cdr.markForCheck();
        }),
        this.tourHost.VoiceGuideConnecting$.pipe(takeUntil(this.destroy$)).subscribe((connecting) => {
          this.TourVoiceGuideConnecting = connecting;
          this.cdr.markForCheck();
        }),
        this.tourHost.PendingOffer$.pipe(takeUntil(this.destroy$)).subscribe((offer) => {
          this.PendingTourOffer = offer;
          this.TourVoiceGuideAvailable = this.tourHost?.IsVoiceGuideAvailable ?? false;
          this.cdr.markForCheck();
        }),
        this.tourHost.Location$.pipe(takeUntil(this.destroy$)).subscribe(() => {
          if (this.ToursMenuOpen) {
            void this.RefreshToursLauncher();
          }
        }),
      );
      void this.tourHost.EnsurePreferencesLoaded().then(() => {
        this.syncShellTourPrefsState(this.tourHost?.GetPreferences() ?? this.TourPrefs);
        this.cdr.markForCheck();
      });
    }

    // Check the current URL to determine if we're loading from a URL-based navigation
    const currentUrl = this.router.url;
    this.urlBasedNavigation = currentUrl.includes('/app/') || currentUrl.includes('/resource/');

    // Wait for workspace initialization to complete before allowing any tab operations.
    // On a deep link the URL's query params are written into the matching restored tab
    // BEFORE the configuration is published, so the URL — not the saved workspace — is what
    // that tab's component first sees (see ApplyDeepLinkToRestoredWorkspace).
    const startupUrl = currentUrl;
    const startupPath = startupUrl.split('?')[0];
    const startupIsDeepLink = startupPath.length > 1 && startupPath !== '/';
    await this.workspaceManager.Initialize(
      user.ID,
      startupIsDeepLink ? { PrepareConfiguration: config => this.applyStartupDeepLink(config, startupUrl) } : undefined
    );

    // Warm lazy Conversations and Core Entity Forms chunks during browser idle right after
    // first paint / workspace hydration so Chat and Record Forms open instantaneously without
    // blocking initial AppModule parse and bootstrap.
    this.lazyModuleRegistry?.ScheduleIdlePrefetch([
      CONVERSATIONS_LAZY_CHUNK_ID,
      '@memberjunction/ng-core-entity-forms',
    ]);

    // A saved tab of a nav item that moved to another app becomes a tab of that app's nav item: once now, before the
    // shell syncs the URL or the active app from the saved tabs, and again each time the user's app list changes.
    this.subscriptions.push(await this.navigationService.WatchMovedNavItemTabs());

    // Subscribe to tab bar visibility changes
    this.subscriptions.push(
      this.workspaceManager.TabBarVisible.subscribe(visible => {
        this.TabBarVisible = visible;
      })
    );

    // The host's chrome policy says its answer may have changed (org or plan switch)
    this.subscriptions.push(
      this.chromePolicy.Changed.subscribe(() => this.onChromePolicyChanged())
    );

    // Sync participant shell chrome policy once startup/UserInfoEngine completes and on updates
    if (this.shellChromePolicyService) {
      this.shellChromePolicyService.Refresh({
        provider: this.ProviderToUse,
        sessionRestrictedToApplicationId: this.authBase.GetSessionScope()?.restrictedToApplicationId ?? null,
      });
      this.subscriptions.push(
        this.shellChromePolicyService.Visibility$
          .pipe(skip(1), takeUntil(this.destroy$))
          .subscribe(() => this.onChromePolicyChanged())
      );
    }

    // Subscribe to the global Activity tracker (Run Pipeline, Sync, Cluster, …)
    this.subscriptions.push(
      this.activityService.Activities$.subscribe(items => {
        this.ActivityItems = items;
        this.ActivityRunningCount = items.filter(i => i.Status === 'running').length;
        if (items.length === 0) this.ActivityOpen = false;
        this.cdr.detectChanges();
      })
    );

    // Subscribe to unread notification count changes and sync OS app/dock badge
    this.subscriptions.push(
      MJNotificationService.UnreadCount$.subscribe(count => {
        this.UnreadNotificationCount = count;
        void this.osNotificationService?.SetBadgeCount(count);
        this.cdr.detectChanges();
      })
    );

    // Route OS notification click deep links through Explorer's NavigationService
    if (this.osNotificationService) {
      this.subscriptions.push(
        this.osNotificationService.Click$.subscribe((event) => {
          if (!this.sharedService) {
            return;
          }
          void NavigateToOSNotificationDeepLink(event, {
            SharedService: this.sharedService,
            NavigationService: this.navigationService,
            AppManager: this.appManager,
            Provider: this.ProviderToUse,
          });
        })
      );
      void this.bootstrapNotificationClientConfigAndPresence();
    }

    // Subscribe to active app changes
    this.subscriptions.push(
      this.appManager.ActiveApp.subscribe(async app => {
        // Capture focus before recomputeNavBarApps()/detectChanges() can remove a focused
        // header button (e.g. a nav-bar app icon with HideNavBarIconWhenActive) or region button.
        const focusInChrome = typeof document !== 'undefined' && IsFocusInSwappableChrome(document.activeElement);
        this.ActiveApp = app;
        this.recomputeNavBarApps();
        this.cdr.detectChanges();
        void this.applyShellLayout(app, focusInChrome);

        // Create default tab when app is activated ONLY if:
        // 1. App has no tabs yet
        // 2. We're not loading from a URL that will create its own tab
        if (app) {
          const existingTabs = this.workspaceManager.GetAppTabs(app.ID);

          if (existingTabs.length === 0) {
            // Check if we're loading from a URL that will create a tab
            const currentUrl = this.router.url;
            const hasResourceUrl = currentUrl.includes('/app/') ||
                                   currentUrl.includes('/resource/');

            // Only create default tab if we're NOT loading from a resource URL
            if (!hasResourceUrl) {
              const tabRequest = await app.CreateDefaultTab();
              if (tabRequest) {
                this.tabService.OpenTab(tabRequest);
              }
            }
          }
        }
      })
    );

    // Subscribe to applications loading - set app based on URL or default to first
    // Use combineLatest to wait for loading to complete before deciding there are no apps
    this.subscriptions.push(
      combineLatest([this.appManager.Applications, this.appManager.Loading]).subscribe(async ([apps, isLoading]) => {
        this.chatWarmup?.unsubscribe();
        // Don't make decisions while still loading - wait for load to complete
        if (isLoading) {
          return;
        }

        // Nav-app list is now populated/changed — refresh the precomputed arrays
        // bound in the header template.
        this.recomputeNavBarApps();

        // An app-locked session (magic link) whose user cannot read, or has no, User Application rows
        // still gets its scoped app: adopt it before deciding there are no apps. Adopting re-emits
        // Applications, which re-enters this handler with the app present.
        const sessionLockedId = this.authBase.GetSessionScope()?.restrictedToApplicationId;
        if (sessionLockedId && this.appManager.AdoptSessionApplication(sessionLockedId)) {
          return;
        }

        // Handle the case where user has no apps at all (only after loading is complete)
        if (apps.length === 0) {
          await this.handleNoAppsAvailable();
          return;
        }

        if (this.HasZeroApplicationGrants) {
          this.HasZeroApplicationGrants = false;
          this.NoAccessRefreshError = '';
          this.IsRefreshingAccess = false;
          this.shellChromePolicyService?.Refresh({
            provider: this.ProviderToUse,
            sessionRestrictedToApplicationId: this.authBase.GetSessionScope()?.restrictedToApplicationId ?? null,
          });
          this.invalidateChromeFlags();
          this.cdr.detectChanges();
        }

        // Replacing the app list cancels pending work, including asynchronous menu resolution.
        this.chatWarmup = ScheduleChatWarmup(apps, md, () =>
          this.ProviderToUse === md && !this.authBase.GetSessionScope()?.restrictedToApplicationId
        );

        // App-locked session (e.g. magic-link): ignore whatever app the URL names
        // (including a pasted /app/home) and keep the user on their scoped app.
        const lockedId = this.authBase.GetSessionScope()?.restrictedToApplicationId;
        if (lockedId) {
          const scopedApp = this.appManager.GetAppById(lockedId);
          if (scopedApp) {
            // Resolve the app the URL currently names and compare by ID — never
            // string-match a hand-rolled name slug, which diverges from a custom
            // Path and would loop the redirect. (navigateToApp uses app.Path.)
            const path = (this.router.url || '').split('#')[0].split('?')[0];
            const urlAppPath = path.match(/\/app\/([^\/?#]+)/)?.[1];
            const currentApp = urlAppPath ? this.appManager.GetAppByPath(decodeURIComponent(urlAppPath)) : undefined;
            if (!currentApp || !UUIDsEqual(currentApp.ID, lockedId)) {
              await this.navigateToApp(scopedApp);
              return;
            }
            // already on the scoped app — fall through to normal handling below
          }
        }

        // Check if URL specifies an app by parsing the browser URL (strip query string and fragment first)
        const currentUrl = this.router.url;
        const currentUrlPath = (currentUrl || '').split('#')[0].split('?')[0];
        const appMatch = currentUrlPath.match(/\/app\/([^\/?#]+)/);

        if (appMatch) {
          const routeAppPath = decodeURIComponent(appMatch[1]);
          // Find the app from the URL by Path (or Name for backwards compatibility)
          const urlApp = this.appManager.GetAppByPath(routeAppPath) || this.appManager.GetAppByName(routeAppPath);

          if (urlApp) {
            // Set the app from URL - takes precedence over workspace restoration
            await this.appManager.SetActiveApp(urlApp.ID);

            // If the URL is just /app/:appName (no nav item), create default tab
            const hasNavItem = currentUrlPath.match(/\/app\/[^\/]+\/[^\/]+/);

            if (!hasNavItem) {
              const existingTabs = this.workspaceManager.GetAppTabs(urlApp.ID);
              if (existingTabs.length === 0) {
                const tabRequest = await urlApp.CreateDefaultTab();
                if (tabRequest) {
                  const urlParams = this.extractQueryParamsFromUrl(currentUrl);
                  if (Object.keys(urlParams).length > 0) {
                    tabRequest.Configuration = {
                      ...(tabRequest.Configuration || {}),
                      queryParams: urlParams
                    };
                  }
                  this.tabService.OpenTab(tabRequest);
                }
              }
            }

            return;
          } else {
            // App not found in user's list - check why and show appropriate dialog
            await this.handleAppAccessError(routeAppPath, apps);
            return;
          }
        }

        // Bare-root landing: URL names no app and nothing is active yet. Land on the
        // declared-default app (lowest Application.DefaultSequence — Home ships at -1),
        // NOT apps[0]: the user-owned Sequence order is a display preference for the
        // app switcher, and reordering it must never change where a session lands.
        const currentActiveApp = this.appManager.GetActiveApp();
        if (!appMatch && !currentActiveApp) {
          await this.openLandingApp(apps);
        }
      })
    );

    // Subscribe to tab open requests from TabService
    this.subscriptions.push(
      this.tabService.TabRequests.subscribe(async request => {
        await this.processTabRequest(request);
      })
    );

    // Replay any tab requests that were queued before we subscribed
    // This handles the case where ResourceResolver creates requests before shell is ready
    const queuedRequests = this.tabService.GetQueuedRequests();
    if (queuedRequests.length > 0 && !this.HasZeroApplicationGrants) {
      for (const request of queuedRequests) {
        await this.processTabRequest(request);
      }
      this.tabService.ClearQueue();
    }

    // Clear urlBasedNavigation flag after initial setup completes
    // This must happen regardless of whether there were queued requests,
    // because apps with zero nav items create tabs directly (not via ResourceResolver)
    // and we still need URL sync to work for subsequent navigation
    if (this.urlBasedNavigation) {
      this.urlBasedNavigation = false;
    }

    // Subscribe to workspace configuration changes to sync URL and active app
    this.subscriptions.push(
      this.workspaceManager.Configuration.subscribe(async config => {
        if (config && this.Initialized) {
          this.latestSyncedConfig = config;
          // Sync active app with active tab's application
          await this.syncActiveAppWithTab(config);
          // STALENESS GUARD: rapid multi-step flows (e.g. the origin crumb's
          // apply-params-then-activate) emit several configurations in one
          // tick, and each handler suspends at the await above. A handler
          // resuming with an OLD snapshot must NOT sync the URL: it would
          // navigate the browser to the previous active tab's URL, and
          // syncWorkspaceWithUrl would then make that stale URL real by
          // re-activating its tab (the "crumb click bounces back to the
          // record" bug). Only the newest emission drives URL and title.
          if (this.latestSyncedConfig !== config) {
            return;
          }
          this.syncUrlWithWorkspace(config);
          // Update browser tab title
          this.updateBrowserTitle(config);
        }
      })
    );

    // Subscribe to router navigation events (for browser back/forward)
    this.subscriptions.push(
      this.router.events.pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd)
      ).subscribe(event => {
        // Record WHEN the url changed, whether or not the shell is ready to act on it: the stamp is
        // what later tells a sync that it is older than an activation it would otherwise override.
        this.lastNavigationAt = Date.now();
        if (this.Initialized) {
          this.syncWorkspaceWithUrl(event.urlAfterRedirects || event.url, this.lastNavigationAt);
        }
      })
    );

    // Check for deep link parameters on initialization
    this.handleDeepLink();

    // Load user avatar and initialize user menu
    await this.loadUserAvatar(user);
    await this.initializeUserMenu();

    // Listen for avatar updates from settings page
    this.subscriptions.push(
      MJGlobal.Instance.GetEventListener(false).subscribe(async (updateEvent) => {
        if (updateEvent.eventCode === 'MJ:OpenNotificationPreferences') {
          this.OnPaletteSettingsRequested();
          return;
        }
        if (updateEvent.eventCode === EventCodes.AvatarUpdated) {
          const md = this.ProviderToUse;
          const currentUserInfo = md.CurrentUser;
          const userEntity = await md.GetEntityObject<MJUserEntity>('MJ: Users');
          await userEntity.Load(currentUserInfo.ID);
          // The user menu reads its own context entity (GetUserDisplayInfo), so refresh it too.
          this.userEntity = userEntity;
          this.userMenu?.UpdateContext({ userEntity });
          this.applyUserAvatar(userEntity);
          this.publishDesktopCompanionUser(userEntity.Name || this.userName);
        }
      })
    );

    // Listen for tenant context changes (e.g., BCSaaS org switching).
    // Two phases:
    //   'start' (eventCode TenantChanging) — show loading screen immediately
    //   'complete' (eventCode TenantChanged) — reload tabs and hide loading screen
    this.subscriptions.push(
      MJGlobal.Instance.GetEventListener(false).subscribe(async event => {
        if (event.event === MJEventType.TenantChanged) {
          if (event.eventCode === 'TenantChanging') {
            this.CurrentLoadingText = 'Switching organization...';
            this.Loading = true;
            this.cdr.detectChanges();
          } else if (event.eventCode === 'TenantChanged' && this.TabContainerRef) {
            try {
              await this.TabContainerRef.ReloadAllTabs();
            } finally {
              this.Loading = false;
              this.cdr.detectChanges();
            }
          }
        }
      })
    );

    // Load searchable entities for search functionality
    await this.loadSearchableEntities();

    this.Initialized = true;
    this.waitingForFirstResource = true;

    // Decide whether to restore workspace state or honor the current URL.
    // If the user navigated to a specific path (deep link, bookmark, typed URL),
    // that URL takes priority — the ResourceResolver will handle tab creation.
    // Only restore workspace state when the URL is bare root (/) or empty.
    const initialUrl = this.router.url.split('?')[0]; // ignore query params for this check
    const isDeepLink = initialUrl.length > 1 && initialUrl !== '/';

    let deepLinkResolved = false;
    if (!this.HasZeroApplicationGrants) {
      if (isDeepLink) {
        // User navigated to a specific URL — sync workspace to match the URL,
        // not the other way around. The ResourceResolver will have created a tab
        // for this URL; we just need to activate it.
        deepLinkResolved = await this.syncWorkspaceWithUrl(this.router.url);
      }

      if (!deepLinkResolved && !this.pendingAppPath) {
        await this.restoreOrOpenFallbackTab();
      }
    }

    // Force change detection to sync Angular's expected values after all async
    // state changes (apps loaded, searchableEntities populated, etc.) to prevent
    // NG0100 ExpressionChangedAfterItHasBeenCheckedError in dev mode
    this.cdr.detectChanges();

    // Explorer is a host where users routinely open interactive component artifacts, so warm the
    // React runtime in the background now that the user is signed in. ArtifactsModule no longer
    // does this on construction (#4802). Non-blocking; Preload() logs and retries on demand.
    this.reactAdapter.Preload();
  }

  /**
   * PrepareConfiguration hook for the startup deep link: when the URL carries query params and
   * resolves to a tab already in the restored workspace, that tab takes the URL's params and
   * becomes active. Runs before any tab component mounts.
   */
  private async applyStartupDeepLink(config: WorkspaceConfiguration, url: string): Promise<WorkspaceConfiguration> {
    const urlParams = this.extractQueryParamsFromUrl(url);
    if (Object.keys(urlParams).length === 0 || !config.tabs?.length) {
      return config;
    }
    // findTabForUrl resolves /app/... URLs through the user's app list, which ApplicationManager
    // is still loading when workspace initialization calls this hook; resolving now would match no
    // app and drop the deep link. Waiting is cheap (the app list loads in parallel with the
    // workspace) and resolves even when loading fails.
    await this.appManager.WhenReady();
    const tab = await this.findTabForUrl(url, config.tabs);
    return tab ? ApplyDeepLinkToRestoredWorkspace(config, tab.id, urlParams, new Date().toISOString()) : config;
  }

  /** @deprecated Use {@link InitializeShell}. */
  async initializeShell(): Promise<void> {
    return this.InitializeShell();
  }

  /**
   * Handle deep links from URL
   * Resource URLs like /resource/record/Companies/123 are handled by ResourceResolver
   * Legacy ?tab= params are supported for backward compatibility
   */
  private handleDeepLink(): void {
    const queryParams = this.route.snapshot.queryParams;
    const tabParam = queryParams['tab'];

    // Legacy support for ?tab= parameters
    if (tabParam) {
      const tabIds = Array.isArray(tabParam) ? tabParam : [tabParam];
      if (tabIds.length > 0) {
        this.workspaceManager.SetActiveTab(tabIds[0]);
      }
    }

    // Note: Resource URLs like /resource/record/EntityName/123 are automatically
    // handled by the ResourceResolver which raises MJ events that the workspace
    // manager listens to. No additional handling needed here.
  }

  /**
   * Process a tab request (from subscription or replay)
   */
  private async processTabRequest(request: any): Promise<void> {
    if (this.HasZeroApplicationGrants) {
      return;
    }
    const app = this.appManager.GetAppById(request.ApplicationId);
    const appColor = app?.GetColor() || '#757575';

    // Determine if this is a URL-based tab request
    // URL-based tabs have appName/resourceType BUT NOT isAppDefault
    // (isAppDefault indicates workspace restoration, not URL navigation)
    const isUrlBasedTab = (request.Configuration?.appName || request.Configuration?.resourceType) &&
                         !request.Configuration?.isAppDefault;

    const currentActiveApp = this.appManager.GetActiveApp();

    // Only set the app as active if:
    // 1. We're initialized (past the startup phase)
    // 2. App is different from current
    // 3. Either NOT in URL-based navigation mode, OR this IS a URL-based tab
    const shouldSetActiveApp = this.Initialized &&
                              app &&
                              !UUIDsEqual(currentActiveApp?.ID, request.ApplicationId) &&
                              (!this.urlBasedNavigation || isUrlBasedTab);

    if (shouldSetActiveApp) {
      await this.appManager.SetActiveApp(request.ApplicationId);
    }

    // Scope URL-driven record opens to the records pool. Assigned HERE rather
    // than at the resolver that built the request: those live in MJExplorer,
    // which this package must not modify, and every one of them funnels
    // through this method anyway. Without it a deep link to a record consumes
    // the NAV temp tab and converts it into a records tab — the asymmetry
    // records opens through NavigationService no longer have.
    if (this.RecordTabsStyle && IsRecordsRegionTab(request.Configuration)) {
      request.TempScope = 'records';
    }

    this.workspaceManager.OpenTab(request, appColor);
  }

  /**
   * Sync active app with the active tab's application
   * Called when workspace configuration changes (e.g., user clicks on a tab in Golden Layout)
   */
  private async syncActiveAppWithTab(config: WorkspaceConfiguration): Promise<void> {
    if (!config.activeTabId) {
      this.titleService.reset();
      return;
    }

    // Find the active tab
    const activeTab = config.tabs?.find(tab => tab.id === config.activeTabId);
    if (!activeTab) {
      this.titleService.reset();
      return;
    }

    const resolvedTabTitle = ResolveRecordTabDisplayTitle(activeTab, this.ProviderToUse);

    // Get the tab's application ID
    const tabAppId = activeTab.applicationId;
    if (!tabAppId) {
      this.titleService.setResourceName(resolvedTabTitle);
      return;
    }

    // Check if this is a system tab (not associated with a registered app)
    if (tabAppId === SYSTEM_APP_ID) {
      this.IsViewingSystemTab = true;
      this.cdr.detectChanges();

      // Don't try to set active app - SYSTEM_APP_ID has no registered app
      // Update browser title with just the tab title (no app context)
      this.titleService.setContext(null, resolvedTabTitle || 'Explorer');
      return;
    }

    // Not a system tab - clear the flag
    this.IsViewingSystemTab = false;
    this.cdr.detectChanges();

    // Records style: records-REGION tabs are a GLOBAL
    // surface — viewing one must never flip the user's app context. Without
    // this guard, resuming a record opened from another app yanked the whole
    // header to that app (the "clicked Records in AI, landed in Data
    // Explorer" bug). The Records pill carries the active state; the nav
    // stays wherever the user is. Records DOCKED to the workspace fall
    // through: they are ordinary main-layout tabs and DO flip app context.
    if (this.RecordTabsStyle && IsRecordsRegionTab(activeTab.configuration)) {
      this.titleService.setContext(this.ActiveApp?.Name || null, resolvedTabTitle);
      return;
    }

    // Check if active app needs to be updated
    const currentActiveApp = this.appManager.GetActiveApp();
    if (!UUIDsEqual(currentActiveApp?.ID, tabAppId)) {
      // Update the active app to match the tab's application
      await this.appManager.SetActiveApp(tabAppId);
    }

    // Update browser title with app and tab context.
    // Prefer navItemName from configuration (always correct) over activeTab.title
    // (which can be stale when switching between apps in single-resource mode).
    const app = this.appManager.GetAppById(tabAppId);
    const appName = app?.Name || null;
    const tabTitle = (activeTab.configuration?.['navItemName'] as string) || resolvedTabTitle || null;
    this.titleService.setContext(appName, tabTitle);
  }

  /**
   * Sync URL with active tab's resource
   */
  /** Tracks the URL most recently pushed by {@link syncUrlWithWorkspace} so programmatic URL syncs are distinguished from browser history navigations. */
  private pendingProgrammaticUrlSync: string | null = null;
  /** Current URL-sync navigation handle observed by {@link handleMissingTabForUrl} without altering its 1-arg signature. */
  private activeUrlSyncHandle: { IsStale: () => boolean } | undefined;

  private async syncUrlWithWorkspace(config: WorkspaceConfiguration): Promise<void> {
    // Don't sync URL during URL-based navigation initialization
    if (this.urlBasedNavigation) {
      return;
    }

    if (this.latestSyncedConfig != null && this.latestSyncedConfig !== config) {
      return;
    }

    if (!config.activeTabId) {
      return;
    }

    // Find the active tab
    const activeTab = config.tabs?.find(tab => tab.id === config.activeTabId);
    if (!activeTab) {
      return;
    }

    const syncedConfigAtStart = this.latestSyncedConfig;
    const syncGeneration = (this.urlSyncGeneration ?? 0) + 1;
    this.urlSyncGeneration = syncGeneration;

    // Build resource URL from tab configuration
    const resourceUrl = await this.buildResourceUrl(activeTab);
    if (
      this.urlBasedNavigation ||
      syncGeneration !== this.urlSyncGeneration ||
      this.latestSyncedConfig !== syncedConfigAtStart ||
      (this.latestSyncedConfig != null && this.latestSyncedConfig !== config)
    ) {
      return;
    }
    if (resourceUrl) {
      // Compare full URLs including query params to detect changes
      const currentUrl = this.router.url;
      const newUrl = resourceUrl;

      // Decode before compare. encodeURIComponent writes `%3A` for the
      // colon in `MJ_BizApps_Orders: Order Headers`; Angular's serializer
      // leaves `:`. A raw !== is permanently true and reloads the route
      // until the tab dies (Person → Orders → New).
      if (!ResourceUrlsEquivalent(currentUrl, newUrl)) {
        // Suppress ResourceResolver for this navigation - we're just syncing the URL
        // to reflect the current active tab, not requesting a new tab to be opened
        this.tabService.SuppressNextResolve();

        // Leaving a record that was deleted: replace its history entry so
        // browser Back can't reopen it as a blank form.
        const leavingRecord = this.parseRecordUrl(currentUrl);
        const replaceUrl = !!leavingRecord &&
          this.tabService.ConsumeRecordUrlReplacement(leavingRecord.EntityName, leavingRecord.RecordId);
        this.pendingProgrammaticUrlSync = resourceUrl;
        try {
          const navigated = await this.router.navigateByUrl(resourceUrl, { replaceUrl });
          if (!navigated && this.pendingProgrammaticUrlSync === resourceUrl) {
            this.pendingProgrammaticUrlSync = null;
          }
        } catch {
          if (this.pendingProgrammaticUrlSync === resourceUrl) {
            this.pendingProgrammaticUrlSync = null;
          }
        }
      }
    }
  }

  /**
   * The record a URL shows, from either record URL shape
   * (`/app/:app/record/:entity/:id` or legacy `/resource/record/:entity/:id`),
   * or null when it is not a record URL. Query string and fragment ignored.
   */
  private parseRecordUrl(url: string): { EntityName: string; RecordId: string } | null {
    const urlPath = url.split(/[?#]/)[0];
    const appRecordMatch = urlPath.match(/^\/app\/[^\/]+\/record\/([^\/]+)\/(.+)$/);
    const legacyRecordMatch = appRecordMatch ? null : urlPath.match(/^\/resource\/record\/([^\/]+)\/(.+)$/);
    const match = appRecordMatch ?? legacyRecordMatch;
    if (!match) {
      return null;
    }
    try {
      return { EntityName: decodeURIComponent(match[1]), RecordId: NormalizeRecordIdForMatch(decodeURIComponent(match[2])) };
    } catch {
      return null;
    }
  }

  /**
   * Sync workspace state with the current URL: find the tab that matches it and activate that tab.
   *
   * TWO CALLERS, not one. Browser back/forward reaches it through the NavigationEnd subscriber, which
   * passes the time that navigation landed. The end of `InitializeShell` also calls it once, to settle
   * a deep-linked url against the restored workspace, and passes nothing.
   *
   * @param url the url to match a tab against.
   * @param navigatedAt when that url became current, as a `Date.now()` reading. It decides whether this
   *   sync is older than the active tab's own activation; see the ordering guard below, which yields
   *   when it is. Defaults to {@link lastNavigationAt}, which for the startup call is construction time
   *   rather than the first navigation — that field's comment says why.
   */
  private async syncWorkspaceWithUrl(url: string, navigatedAt: number = this.lastNavigationAt): Promise<boolean> {
    if (this.HasZeroApplicationGrants) {
      return false;
    }
    const config = this.workspaceManager.GetConfiguration();
    if (!config?.tabs) {
      return false;
    }

    // Consume pending programmatic URL sync marker when this call is the framework's own mirror
    const isProgrammaticSync =
      this.pendingProgrammaticUrlSync != null &&
      ResourceUrlsEquivalent(this.pendingProgrammaticUrlSync, url);
    if (isProgrammaticSync) {
      this.pendingProgrammaticUrlSync = null;
    }

    // Check stale-URL ordering BEFORE invalidating any in-flight navigation or awaiting URL
    // resolution: a stale NavigationEnd older than the current tab's activation must yield
    // immediately without cancelling newer user navigations.
    const activeTabAtStart = config.tabs.find(t => t.id === config.activeTabId);
    const activatedAtStart = activeTabAtStart?.lastAccessedAt ? Date.parse(activeTabAtStart.lastAccessedAt) : 0;
    if (Number.isFinite(activatedAtStart) && activatedAtStart > navigatedAt && activatedAtStart <= Date.now()) {
      return true;
    }

    // For genuine browser history / deep-link navigations (not framework-generated URL syncs),
    // supersede any in-flight async navigation BEFORE awaiting findTabForUrl so a suspended chat
    // chip or opener cannot complete during URL lookup and steal focus or trip the timestamp guard.
    const navHandle = !isProgrammaticSync ? this.navigationService?.CancelPendingNavigation?.() : undefined;

    // Find the tab that matches this URL (null when workspace has no tabs yet,
    // which falls through to handleMissingTabForUrl below so deep links still open).
    const matchingTab = config.tabs.length > 0 ? await this.findTabForUrl(url, config.tabs) : null;
    if (navHandle?.IsStale()) {
      return false;
    }

    if (matchingTab && matchingTab.id !== config.activeTabId) {
      /**
       * ORDERING. A url sync must not override an activation that happened AFTER this url was
       * current, because then the url is the stale fact, not the active tab.
       *
       * The case that motivated this: opening a new record activates its tab immediately, and the
       * record's own url is written a few milliseconds later. A NavigationEnd for the PREVIOUS url
       * is still in flight; when it resolves, findTabForUrl matches the nav tab, and switching back
       * to it hides the records region -- with a fully rendered form inside it -- permanently,
       * because the records region cannot re-activate itself once it stops being shown.
       *
       * Measured before this guard: the switch happened on every new-deal open, and whether the
       * user saw a form at all depended on whether it had finished rendering first. Suppressing
       * exactly this call took a usable form from 12/18 opens to 18/18 (Fisher p = 0.0095).
       *
       * This deliberately compares TIMES rather than tab kinds. Back/forward navigation must still
       * move the active tab, and it arrives here too -- but there the navigation is newer than the
       * activation, so it wins, which is correct. A "don't leave a record tab" guard would break it.
       */
      const latest = this.workspaceManager.GetConfiguration();
      const activeTab = latest?.tabs.find(t => t.id === latest.activeTabId);
      const activatedAt = activeTab?.lastAccessedAt ? Date.parse(activeTab.lastAccessedAt) : 0;
      /**
       * A STAMP FROM THE FUTURE IS NOT EVIDENCE, because it did not come from this clock.
       *
       * The workspace configuration — `lastAccessedAt` included — is saved to `MJ: Workspaces` and
       * restored unchanged on the next load, on any device, and nothing on restore restamps the active
       * tab. So a tab stamped on a machine whose clock runs ahead keeps an `activatedAt` that beats
       * every `navigatedAt` here, and the guard would then suppress EVERY url sync until something
       * called `SetActiveTab` locally: back, forward and the startup deep link would all silently do
       * nothing until the user clicked a tab.
       *
       * Measured in review with the active tab stamped five minutes ahead: no `SetActiveTab` at all,
       * where `next` switched. Clamping to "not later than now" restores both cases and costs one
       * condition. An activation cannot legitimately be in this clock's future, so nothing real is
       * excluded.
       */
      // `Number.isFinite` is belt-and-braces, not load-bearing: an unparseable `lastAccessedAt` gives
      // NaN, and `NaN > navigatedAt` is already false, so the guard declines to yield either way. It
      // stays because it says what the comparison relies on, but removing it changes no behaviour and
      // breaks no test — do not read it as the thing that handles NaN.
      if (Number.isFinite(activatedAt) && activatedAt > navigatedAt && activatedAt <= Date.now()) {
        return true;
      }
      // If the URL carries query params that differ from the matching tab's config, sync them
      // before activating so syncUrlWithWorkspace doesn't overwrite the URL with stale params.
      // When the URL is a bare app-level URL (/app/:appName) with no query params, preserve the
      // default tab's saved queryParams state (matching ApplyDeepLinkToRestoredWorkspace).
      const urlParams = this.extractQueryParamsFromUrl(url);
      const isBareAppOnlyUrl = /^\/app\/[^\/]+$/.test(url.split('?')[0]) && Object.keys(urlParams).length === 0;
      const tabParams = (matchingTab.configuration?.['queryParams'] || {}) as Record<string, string>;
      if (!isBareAppOnlyUrl && !this.queryParamsEqual(urlParams, tabParams) && typeof this.workspaceManager.UpdateTabConfiguration === 'function') {
        this.urlBasedNavigation = true;
        try {
          this.workspaceManager.UpdateTabConfiguration(matchingTab.id, {
            queryParams: Object.keys(urlParams).length > 0 ? urlParams : undefined
          });
          this.navigationService?.NotifyQueryParamsChanged?.(matchingTab.id, urlParams);
        } finally {
          this.urlBasedNavigation = false;
        }
      }
      // Activate the matching tab
      this.workspaceManager.SetActiveTab(matchingTab.id);
      return true;
    } else if (matchingTab && matchingTab.id === config.activeTabId) {
      // Same tab is already active, but query params may have changed (back/forward within nav item)
      const urlParams = this.extractQueryParamsFromUrl(url);
      const isBareAppOnlyUrl = /^\/app\/[^\/]+$/.test(url.split('?')[0]) && Object.keys(urlParams).length === 0;
      const tabParams = (matchingTab.configuration?.['queryParams'] || {}) as Record<string, string>;
      if (!isBareAppOnlyUrl && !this.queryParamsEqual(urlParams, tabParams)) {
        // URL is source of truth during back/forward — update tab config to match.
        this.urlBasedNavigation = true;
        try {
          this.workspaceManager.UpdateTabConfiguration(matchingTab.id, {
            queryParams: Object.keys(urlParams).length > 0 ? urlParams : undefined
          });
          this.navigationService.NotifyQueryParamsChanged(matchingTab.id, urlParams);
        } finally {
          this.urlBasedNavigation = false;
        }
      }
      return true;
    } else if (!matchingTab) {
      const prevHandle = this.activeUrlSyncHandle;
      this.activeUrlSyncHandle = navHandle;
      try {
        const handled = await this.handleMissingTabForUrl(url);
        return handled !== false;
      } finally {
        if (this.activeUrlSyncHandle === navHandle) {
          this.activeUrlSyncHandle = prevHandle;
        }
      }
    }
    return false;
  }

  /**
   * Restores the active workspace tab (syncing the active app and URL) or, when no active tab
   * exists (such as a fresh workspace after an invalid deep link suppressed default tab creation),
   * opens a default tab on the active or landing application so the loading screen always clears.
   */
  private async restoreOrOpenFallbackTab(): Promise<void> {
    if (this.HasZeroApplicationGrants) {
      return;
    }
    const config = this.workspaceManager.GetConfiguration();
    const activeTab = config?.activeTabId
      ? config.tabs?.find(tab => tab.id === config.activeTabId)
      : undefined;

    if (config && activeTab) {
      await this.syncActiveAppWithTab(config);
      await this.syncUrlWithWorkspace(config);
      return;
    }

    if (config?.tabs && config.tabs.length > 0) {
      const fallbackTab = config.tabs[0];
      this.workspaceManager.SetActiveTab(fallbackTab.id);
      const updatedConfig = this.workspaceManager.GetConfiguration() ?? { ...config, activeTabId: fallbackTab.id };
      await this.syncActiveAppWithTab(updatedConfig);
      await this.syncUrlWithWorkspace(updatedConfig);
      return;
    }

    let activeApp = this.appManager.GetActiveApp();
    if (!activeApp) {
      const allApps = this.appManager.GetAllApps?.() ?? [];
      if (allApps.length > 0) {
        await this.openLandingApp(allApps);
        activeApp = this.appManager.GetActiveApp();
      }
    }

    if (activeApp) {
      const existingAppTabs = this.workspaceManager.GetAppTabs?.(activeApp.ID) ?? [];
      if (existingAppTabs.length === 0) {
        const defaultTabRequest = await activeApp.CreateDefaultTab();
        if (defaultTabRequest) {
          this.tabService.OpenTab(defaultTabRequest);
        }
      }
      const latestConfig = this.workspaceManager.GetConfiguration();
      if (latestConfig?.activeTabId) {
        await this.syncUrlWithWorkspace(latestConfig);
      } else {
        this.router.navigateByUrl(this.appManager.GetAppUrl(activeApp), { replaceUrl: true });
      }
    }
  }

  /**
   * Extract query params from a URL string, stripping any fragment (#hash).
   */
  private extractQueryParamsFromUrl(url: string): Record<string, string> {
    const fragmentIndex = url.indexOf('#');
    const cleanUrl = fragmentIndex !== -1 ? url.substring(0, fragmentIndex) : url;
    const queryIndex = cleanUrl.indexOf('?');
    if (queryIndex === -1) return {};
    const params = new URLSearchParams(cleanUrl.substring(queryIndex + 1));
    return this.urlSearchParamsToRecord(params);
  }

  private urlSearchParamsToRecord(params: URLSearchParams): Record<string, string> {
    const safeEntries: Array<[string, string]> = [];
    params.forEach((value, key) => {
      if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
        safeEntries.push([key, value]);
      }
    });
    return Object.fromEntries(safeEntries);
  }

  /**
   * Compare two query param records for equality, normalizing encoding differences
   * (URLSearchParams encodes spaces as +, Angular Router uses %20).
   */
  private queryParamsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(key =>
      decodeURIComponent(a[key]?.replace(/\+/g, ' ') || '') ===
      decodeURIComponent(b[key]?.replace(/\+/g, ' ') || '')
    );
  }

  /**
   * Handle the case where no tab matches the URL during back/forward navigation.
   * Creates new tabs for resources when the original tab was replaced.
   * Returns true when a valid resource/tab was opened, or false when the URL did not resolve.
   */
  private async handleMissingTabForUrl(url: string): Promise<boolean> {
    const navHandle = this.activeUrlSyncHandle;
    const urlPath = url.split('?')[0];
    const queryString = url.split('?')[1] || '';
    const queryParams = new URLSearchParams(queryString);

    // Use urlBasedNavigation flag to prevent syncUrlWithWorkspace from triggering again
    this.urlBasedNavigation = true;
    try {
      // Check for app-scoped record URL: /app/:appName/record/:entityName/:recordId
      const appRecordMatch = urlPath.match(/^\/app\/([^\/]+)\/record\/([^\/]+)\/(.+)$/);
      if (appRecordMatch) {
        const entityName = decodeURIComponent(appRecordMatch[2]);
        const recordId = decodeURIComponent(appRecordMatch[3]);
        return this.openRecordFromUrl(entityName, recordId, queryParams);
      }

      // Check for app-scoped view URL: /app/:appName/view/:viewId
      const appViewMatch = urlPath.match(/^\/app\/([^\/]+)\/view\/([^\/]+)$/);
      if (appViewMatch && appViewMatch[2] !== 'dynamic') {
        const viewId = appViewMatch[2];
        this.navigationService.OpenView(viewId, 'View');
        return true;
      }

      // Check for app-scoped dynamic view URL: /app/:appName/view/dynamic/:entityName
      const appDynamicViewMatch = urlPath.match(/^\/app\/([^\/]+)\/view\/dynamic\/(.+)$/);
      if (appDynamicViewMatch) {
        const entityName = decodeURIComponent(appDynamicViewMatch[2]);
        if (!this.isKnownEntity(entityName)) {
          return false;
        }
        const extraFilter = queryParams.get('ExtraFilter') || queryParams.get('extraFilter') || undefined;
        const alternateBaseView = queryParams.get('AlternateBaseView') || queryParams.get('alternateBaseView') || queryParams.get('abv') || undefined;
        this.navigationService.OpenDynamicView(entityName, extraFilter, alternateBaseView ? { alternateBaseView } : undefined);
        return true;
      }

      // Check for app-scoped dashboard URL: /app/:appName/dashboard/:dashboardId. The tab goes to
      // the URL's application, where the ResourceResolver also opens it.
      const openedDashboard = OpenDashboardForUrl(urlPath, {
        FindApp: (appPath) => this.appManager.GetAppByPath(appPath) || this.appManager.GetAppByName(appPath),
        OpenDashboard: (dashboardId, dashboardName, options) => this.navigationService.OpenDashboard(dashboardId, dashboardName, options),
      });
      if (openedDashboard) {
        return true;
      }

      // Check for app-scoped artifact URL: /app/:appName/artifact/:artifactId
      const appArtifactMatch = urlPath.match(/^\/app\/([^\/]+)\/artifact\/(.+)$/);
      if (appArtifactMatch) {
        const artifactId = appArtifactMatch[2];
        this.navigationService.OpenArtifact(artifactId, 'Artifact');
        return true;
      }

      // Check for app-scoped query URL: /app/:appName/query/:queryId
      const appQueryMatch = urlPath.match(/^\/app\/([^\/]+)\/query\/(.+)$/);
      if (appQueryMatch) {
        const queryId = appQueryMatch[2];
        this.navigationService.OpenQuery(queryId, 'Query');
        return true;
      }

      // Check for app-scoped search URL: /app/:appName/search/:searchInput
      const appSearchMatch = urlPath.match(/^\/app\/([^\/]+)\/search\/(.+)$/);
      if (appSearchMatch) {
        const searchInput = decodeURIComponent(appSearchMatch[2]);
        this.navigationService.OpenSearch(searchInput);
        return true;
      }

      // Check for app nav item URL: /app/:appName/:navItemName
      const appNavItemMatch = urlPath.match(/^\/app\/([^\/]+)\/([^\/]+)$/);
      if (appNavItemMatch) {
        const appPath = decodeURIComponent(appNavItemMatch[1]);
        const navItemName = decodeURIComponent(appNavItemMatch[2]);
        const apps = this.appManager.GetAllApps();
        const app = this.appManager.GetAppByPath(appPath) || this.appManager.GetAppByName(appPath);

        if (app) {
          let targetApp = app;
          const navItems = await app.GetNavItems();
          if (navHandle?.IsStale()) {
            return false;
          }
          let navItem = navItems.find(
            item => item.Label?.trim().toLowerCase() === navItemName.trim().toLowerCase()
          );
          let extraParams: Record<string, string> | undefined;

          if (!navItem) {
            const resolvedMove = await ResolveMovedNavItem(app.Name, navItemName, apps);
            if (navHandle?.IsStale()) {
              return false;
            }
            if (resolvedMove) {
              const movedNavItems = await resolvedMove.App.GetNavItems();
              if (navHandle?.IsStale()) {
                return false;
              }
              const movedCandidate = movedNavItems.find(
                item => item.Label?.trim().toLowerCase() === resolvedMove.Move.ToNavItem.trim().toLowerCase()
              );
              if (movedCandidate) {
                targetApp = resolvedMove.App;
                navItem = movedCandidate;
                extraParams = resolvedMove.Move.ToQueryParams;
              }
            }
          }

          if (navItem) {
            await this.appManager.SetActiveApp(targetApp.ID);
            if (navHandle?.IsStale() || !this.appManager.GetAppById(targetApp.ID)) {
              return false;
            }
            // Parse query params to pass as configuration
            const qpObj = { ...(extraParams ?? {}), ...this.urlSearchParamsToRecord(queryParams) };
            this.navigationService.OpenNavItem(
              targetApp.ID,
              navItem,
              targetApp.GetColor(),
              Object.keys(qpObj).length > 0 ? { queryParams: qpObj } : undefined
            );
            return true;
          } else {
            await this.appManager.SetActiveApp(app.ID);
            if (navHandle?.IsStale() || !this.appManager.GetAppById(app.ID)) {
              return false;
            }
            console.warn('handleMissingTabForUrl: nav item not found or restricted:', navItemName, 'in app:', appPath);
            // Fall back to the app's default permitted nav item so deep-linking to a
            // role-restricted or removed nav item redirects cleanly instead of leaving a blank workspace.
            const fallbackNavItem = navItems.find(item => (item as { isDefault?: boolean }).isDefault) || navItems[0];
            if (fallbackNavItem) {
              this.navigationService.OpenNavItem(
                app.ID,
                fallbackNavItem,
                app.GetColor()
              );
              return true;
            }
          }
        } else {
          const resolvedMove =
            (await ResolveMovedNavItem(appPath, navItemName, apps)) ??
            ResolveRetiredApplication(appPath, apps);
          if (navHandle?.IsStale()) {
            return false;
          }
          if (resolvedMove) {
            const movedNavItems = await resolvedMove.App.GetNavItems();
            if (navHandle?.IsStale()) {
              return false;
            }
            const movedCandidate = movedNavItems.find(
              item => item.Label?.trim().toLowerCase() === resolvedMove.Move.ToNavItem.trim().toLowerCase()
            );
            if (movedCandidate) {
              await this.appManager.SetActiveApp(resolvedMove.App.ID);
              if (navHandle?.IsStale() || !this.appManager.GetAppById(resolvedMove.App.ID)) {
                return false;
              }
              const qpObj = {
                ...(resolvedMove.Move.ToQueryParams ?? {}),
                ...this.urlSearchParamsToRecord(queryParams),
              };
              this.navigationService.OpenNavItem(
                resolvedMove.App.ID,
                movedCandidate,
                resolvedMove.App.GetColor(),
                Object.keys(qpObj).length > 0 ? { queryParams: qpObj } : undefined
              );
              return true;
            }
          }
        }
        return false;
      }

      // Check for app-only URL: /app/:appName
      const appOnlyMatch = urlPath.match(/^\/app\/([^\/]+)$/);
      if (appOnlyMatch) {
        const appPath = decodeURIComponent(appOnlyMatch[1]);
        const apps = this.appManager.GetAllApps();
        const app = this.appManager.GetAppByPath(appPath) || this.appManager.GetAppByName(appPath);

        if (app) {
          const qpObj = this.urlSearchParamsToRecord(queryParams);
          const navItems = await app.GetNavItems();
          if (navHandle?.IsStale()) {
            return false;
          }
          // Only auto-create tabs for apps with zero nav items
          // Apps with nav items should have had their tabs preserved
          if (navItems.length === 0) {
            const defaultTab = await app.CreateDefaultTab();
            if (!defaultTab || navHandle?.IsStale() || !this.appManager.GetAppById(app.ID)) {
              return false;
            }
            // Set the app as active and verify activation succeeded before opening tab
            await this.appManager.SetActiveApp(app.ID);
            const activeAfter = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null;
            if (
              navHandle?.IsStale() ||
              !this.appManager.GetAppById(app.ID) ||
              (typeof this.appManager.GetActiveApp === 'function' && (!activeAfter || !UUIDsEqual(activeAfter.ID, app.ID)))
            ) {
              return false;
            }
            if (Object.keys(qpObj).length > 0) {
              defaultTab.Configuration = {
                ...(defaultTab.Configuration || {}),
                queryParams: qpObj
              };
            }
            this.workspaceManager.OpenTab(defaultTab, app.GetColor());
            return true;
          } else {
            // App has nav items — activate the app and its default nav item
            await this.appManager.SetActiveApp(app.ID);
            if (navHandle?.IsStale()) {
              return false;
            }
            const defaultNavItem = navItems.find(item => (item as { isDefault?: boolean }).isDefault) || navItems[0];
            if (defaultNavItem) {
              this.navigationService.OpenNavItem(
                app.ID,
                defaultNavItem,
                app.GetColor(),
                Object.keys(qpObj).length > 0 ? { queryParams: qpObj } : undefined
              );
              return true;
            }
          }
        } else {
          const resolved = ResolveRetiredApplication(appPath, apps);
          if (resolved) {
            const movedNavItems = await resolved.App.GetNavItems();
            if (navHandle?.IsStale()) {
              return false;
            }
            const movedCandidate = movedNavItems.find(
              item => item.Label?.trim().toLowerCase() === resolved.Move.ToNavItem.trim().toLowerCase()
            );
            if (movedCandidate) {
              await this.appManager.SetActiveApp(resolved.App.ID);
              if (navHandle?.IsStale() || !this.appManager.GetAppById(resolved.App.ID)) {
                return false;
              }
              const qpObj = {
                ...(resolved.Move.ToQueryParams ?? {}),
                ...this.urlSearchParamsToRecord(queryParams),
              };
              this.navigationService.OpenNavItem(
                resolved.App.ID,
                movedCandidate,
                resolved.App.GetColor(),
                Object.keys(qpObj).length > 0 ? { queryParams: qpObj } : undefined
              );
              return true;
            }
          }
        }
        return false;
      }

      // Legacy resource URLs (backward compatibility)
      // Check for legacy record URL: /resource/record/:entityName/:recordId
      const legacyRecordMatch = urlPath.match(/^\/resource\/record\/([^\/]+)\/(.+)$/);
      if (legacyRecordMatch) {
        const entityName = decodeURIComponent(legacyRecordMatch[1]);
        const recordId = decodeURIComponent(legacyRecordMatch[2]);
        return this.openRecordFromUrl(entityName, recordId, queryParams);
      }

      // Check for legacy dynamic view URL: /resource/view/dynamic/:entityName
      const legacyDynamicViewMatch = urlPath.match(/^\/resource\/view\/dynamic\/(.+)$/);
      if (legacyDynamicViewMatch) {
        const entityName = decodeURIComponent(legacyDynamicViewMatch[1]);
        if (!this.isKnownEntity(entityName)) {
          return false;
        }
        const extraFilter = queryParams.get('ExtraFilter') || queryParams.get('extraFilter') || undefined;
        const alternateBaseView = queryParams.get('AlternateBaseView') || queryParams.get('alternateBaseView') || queryParams.get('abv') || undefined;
        this.navigationService.OpenDynamicView(entityName, extraFilter, alternateBaseView ? { alternateBaseView } : undefined);
        return true;
      }

      // Check for legacy view URL: /resource/view/:viewId
      const legacyViewMatch = urlPath.match(/^\/resource\/view\/([^\/]+)$/);
      if (legacyViewMatch && legacyViewMatch[1] !== 'dynamic') {
        const viewId = legacyViewMatch[1];
        this.navigationService.OpenView(viewId, 'View');
        return true;
      }

      // Check for legacy dashboard URL: /resource/dashboard/:dashboardId
      const legacyDashboardMatch = urlPath.match(/^\/resource\/dashboard\/(.+)$/);
      if (legacyDashboardMatch) {
        const dashboardId = legacyDashboardMatch[1];
        this.navigationService.OpenDashboard(dashboardId, 'Dashboard');
        return true;
      }

      // Check for legacy artifact URL: /resource/artifact/:artifactId
      const legacyArtifactMatch = urlPath.match(/^\/resource\/artifact\/(.+)$/);
      if (legacyArtifactMatch) {
        this.navigationService.OpenArtifact(legacyArtifactMatch[1], 'Artifact');
        return true;
      }

      // Check for legacy query URL: /resource/query/:queryId
      const legacyQueryMatch = urlPath.match(/^\/resource\/query\/(.+)$/);
      if (legacyQueryMatch) {
        this.navigationService.OpenQuery(legacyQueryMatch[1], 'Query');
        return true;
      }

      // Check for legacy search URL: /resource/search/:searchInput
      const legacySearchMatch = urlPath.match(/^\/resource\/search\/(.+)$/);
      if (legacySearchMatch) {
        this.navigationService.OpenSearch(decodeURIComponent(legacySearchMatch[1]));
        return true;
      }

      return false;
    } finally {
      this.urlBasedNavigation = false;
    }
  }

  /**
   * Checks whether an entity exists in metadata when metadata is loaded.
   * When metadata is empty (e.g. lightweight unit test harnesses), returns true.
   */
  private isKnownEntity(entityName: string): boolean {
    let md: ReturnType<ShellComponent['getProviderSafe']> = null;
    try {
      md = this.getProviderSafe();
    } catch {
      return true;
    }
    const entities = md?.Entities;
    if (!entities || entities.length === 0) {
      return true;
    }
    return !!md?.EntityByName(entityName);
  }

  private getProviderSafe(): ShellComponent['ProviderToUse'] | null {
    return this.ProviderToUse ?? null;
  }

  /**
   * Recreate a record tab from a URL. `/new` is OpenNewEntityRecord — feeding
   * the sentinel through OpenEntityRecord produced an empty CompositeKey and
   * another forced tab, which is the loop that killed the browser.
   */
  private openRecordFromUrl(entityName: string, recordId: string, queryParams: URLSearchParams): boolean {
    if (!this.isKnownEntity(entityName)) {
      LogError(`Entity ${entityName} not found in metadata`);
      return false;
    }
    // Recreating from browser history must keep `?form=standard` (MJ#4755),
    // or back/forward would reopen the record in the custom form.
    const formMode = ReadStandardFormQuery({ [FORM_MODE_QUERY_PARAM]: queryParams.get(FORM_MODE_QUERY_PARAM) });
    if (IsNewEntityRecordUrlId(recordId)) {
      const nrv = queryParams.get(NEW_RECORD_VALUES_QUERY_PARAM) ?? undefined;
      this.navigationService.OpenNewEntityRecord(entityName, {
        newRecordValues: nrv,
        recordSource: 'none',
        formMode,
        Provider: this.ProviderToUse,
      });
      return true;
    }
    const compositeKey = new CompositeKey();
    compositeKey.SimpleLoadFromURLSegment(recordId);
    this.navigationService.OpenEntityRecord(entityName, compositeKey, {
      recordSource: 'none',
      formMode,
      ForceEntityForm: true,
      Provider: this.ProviderToUse,
    });
    return true;
  }

  private recordTabMatchesUrl(tab: WorkspaceTab, entityName: string, recordId: string): boolean {
    const tabConfig = tab.configuration || {};
    const tabEntity = (tabConfig['Entity'] || tabConfig['entity']) as string | undefined;
    const tabRecordId = (tabConfig['recordId'] ?? tab.resourceRecordId) as string | undefined;
    return RecordUrlMatchesTab(entityName, recordId, tabEntity, tabRecordId);
  }

  /**
   * Find the tab that matches a given URL
   */
  private async findTabForUrl(url: string, tabs: WorkspaceTab[]): Promise<WorkspaceTab | null> {
    // Parse the URL to extract resource info
    const urlPath = url.split('?')[0];

    // Check for app nav item URL: /app/:appName/:navItemName
    const appNavMatch = urlPath.match(/^\/app\/([^\/]+)\/([^\/]+)$/);
    if (appNavMatch) {
      const appPath = decodeURIComponent(appNavMatch[1]);
      const navItemName = decodeURIComponent(appNavMatch[2]);

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const tabAppName = tabConfig['appName'] as string | undefined;
        const tabNavItemName = tabConfig['navItemName'] as string | undefined;

        if (!tabAppName || !tabNavItemName) return false;

        // Match by app path/name and nav item name (case-insensitive), including moved & retired-app nav items
        const apps = this.appManager.GetAllApps();
        const app = this.appManager.GetAppByPath(appPath) || this.appManager.GetAppByName(appPath);
        if (!app) {
          const movedRetired = FindMovedNavItem(appPath, navItemName);
          const movedRetiredApp = movedRetired?.FromApplicationRetired
            ? FindMovedNavItemApp(movedRetired, apps)
            : undefined;
          if (!movedRetired || !movedRetiredApp) return false;
          const matchesTargetApp =
            tabAppName.toLowerCase() === movedRetiredApp.Name.toLowerCase() ||
            UUIDsEqual(tab.applicationId, movedRetiredApp.ID);
          return matchesTargetApp && tabNavItemName.toLowerCase() === movedRetired.ToNavItem.toLowerCase();
        }

        const moved = FindMovedNavItem(app.Name, navItemName);
        const movedApp = moved ? FindMovedNavItemApp(moved, apps) : undefined;

        const appMatches =
          tabAppName.toLowerCase() === app.Name.toLowerCase() ||
          UUIDsEqual(tab.applicationId, app.ID) ||
          (movedApp !== undefined &&
            (tabAppName.toLowerCase() === movedApp.Name.toLowerCase() ||
              UUIDsEqual(tab.applicationId, movedApp.ID)));
        const navMatches =
          tabNavItemName.toLowerCase() === navItemName.toLowerCase() ||
          (moved !== null && tabNavItemName.toLowerCase() === moved.ToNavItem.toLowerCase());

        return appMatches && navMatches;
      }) || null;
    }

    // Check for app-only URL: /app/:appName
    const appOnlyMatch = urlPath.match(/^\/app\/([^\/]+)$/);
    if (appOnlyMatch) {
      const appPath = decodeURIComponent(appOnlyMatch[1]);
      const app = this.appManager.GetAppByPath(appPath) || this.appManager.GetAppByName(appPath);

      if (app) {
        // First, try to find a tab with isAppDefault for this app
        const defaultTab = tabs.find(tab => {
          const tabConfig = tab.configuration || {};
          return UUIDsEqual(tab.applicationId, app.ID) && tabConfig['isAppDefault'] === true;
        });
        if (defaultTab) {
          return defaultTab;
        }

        // Fallback for apps with zero nav items: match ANY tab belonging to this app
        // This handles the case where the default tab was replaced when navigating away
        const navItems = await app.GetNavItems();
        if (navItems.length === 0) {
          return tabs.find(tab => UUIDsEqual(tab.applicationId, app.ID)) || null;
        }

        // For apps with nav items, an app-level URL (/app/:appName) resolves to the default nav item's tab
        const defaultNavItem = navItems.find(item => (item as { isDefault?: boolean }).isDefault) || navItems[0];
        if (defaultNavItem) {
          return tabs.find(tab => {
            const tabConfig = tab.configuration || {};
            const tabAppName = tabConfig['appName'] as string | undefined;
            const tabNavItemName = tabConfig['navItemName'] as string | undefined;
            const appMatches = (tabAppName && tabAppName.toLowerCase() === app.Name.toLowerCase()) ||
                               UUIDsEqual(tab.applicationId, app.ID);
            return appMatches && tabNavItemName?.toLowerCase() === defaultNavItem.Label?.toLowerCase();
          }) || null;
        }

        return null;
      }
    }

    // Check for app-scoped resource URLs (new pattern)
    // Pattern: /app/:appName/:resourceType/:param1/:param2?

    // Dashboard: /app/:appName/dashboard/:dashboardId
    const appDashboardUrl = ParseAppDashboardUrl(urlPath);
    if (appDashboardUrl) {
      const app = this.appManager.GetAppByPath(appDashboardUrl.AppPath) || this.appManager.GetAppByName(appDashboardUrl.AppPath);
      return FindDashboardTabForUrl(tabs, appDashboardUrl.DashboardId, app?.ID);
    }

    // Record: /app/:appName/record/:entityName/:recordId
    const appRecordMatch = urlPath.match(/^\/app\/([^\/]+)\/record\/([^\/]+)\/(.+)$/);
    if (appRecordMatch) {
      const entityName = decodeURIComponent(appRecordMatch[2]);
      const recordId = decodeURIComponent(appRecordMatch[3]);
      return tabs.find(tab => this.recordTabMatchesUrl(tab, entityName, recordId)) || null;
    }

    // Dynamic view: /app/:appName/view/dynamic/:entityName
    const appDynamicViewMatch = urlPath.match(/^\/app\/([^\/]+)\/view\/dynamic\/(.+)$/);
    if (appDynamicViewMatch) {
      const entityName = decodeURIComponent(appDynamicViewMatch[2]);

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabEntity = (tabConfig['Entity'] || tabConfig['entity']) as string | undefined;
        const isDynamic = tabConfig['isDynamic'] as boolean | undefined;

        return (resourceType === 'user views' || resourceType === 'mj: user views') &&
               isDynamic &&
               tabEntity?.toLowerCase() === entityName.toLowerCase();
      }) || null;
    }

    // Saved view: /app/:appName/view/:viewId
    const appViewMatch = urlPath.match(/^\/app\/([^\/]+)\/view\/([^\/]+)$/);
    if (appViewMatch) {
      const viewId = appViewMatch[2];

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabViewId = (tabConfig['viewId'] || tabConfig['recordId'] || tab.resourceRecordId) as string | undefined;

        return (resourceType === 'user views' || resourceType === 'mj: user views') && tabViewId === viewId;
      }) || null;
    }

    // Query: /app/:appName/query/:queryId
    const appQueryMatch = urlPath.match(/^\/app\/([^\/]+)\/query\/(.+)$/);
    if (appQueryMatch) {
      const queryId = appQueryMatch[2];

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabQueryId = (tabConfig['queryId'] || tabConfig['recordId'] || tab.resourceRecordId) as string | undefined;

        return resourceType === 'queries' && tabQueryId === queryId;
      }) || null;
    }

    // Artifact: /app/:appName/artifact/:artifactId
    const appArtifactMatch = urlPath.match(/^\/app\/([^\/]+)\/artifact\/(.+)$/);
    if (appArtifactMatch) {
      const artifactId = appArtifactMatch[2];

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabArtifactId = (tabConfig['artifactId'] || tabConfig['recordId'] || tab.resourceRecordId) as string | undefined;

        return resourceType === 'artifacts' && tabArtifactId === artifactId;
      }) || null;
    }

    // Search: /app/:appName/search/:searchInput
    const appSearchMatch = urlPath.match(/^\/app\/([^\/]+)\/search\/(.+)$/);
    if (appSearchMatch) {
      const searchInput = decodeURIComponent(appSearchMatch[2]);

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabSearchInput = (tabConfig['SearchInput'] || tab.resourceRecordId) as string | undefined;

        return resourceType === 'search results' && tabSearchInput === searchInput;
      }) || null;
    }

    // Legacy resource URLs (kept for backward compatibility)
    // Check for resource record URL: /resource/record/:entityName/:recordId
    const recordMatch = urlPath.match(/^\/resource\/record\/([^\/]+)\/(.+)$/);
    if (recordMatch) {
      const entityName = decodeURIComponent(recordMatch[1]);
      const recordId = decodeURIComponent(recordMatch[2]);
      return tabs.find(tab => this.recordTabMatchesUrl(tab, entityName, recordId)) || null;
    }

    // Check for view URL: /resource/view/:viewId
    const viewMatch = urlPath.match(/^\/resource\/view\/([^\/]+)$/);
    if (viewMatch) {
      const viewId = viewMatch[1];

      // Check if it's a dynamic view
      if (viewId === 'dynamic') {
        // Dynamic views include entity name in a different path
        return null; // Let the resolver handle dynamic views
      }

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabViewId = (tabConfig['viewId'] || tabConfig['recordId'] || tab.resourceRecordId) as string | undefined;

        return resourceType === 'user views' && tabViewId === viewId;
      }) || null;
    }

    // Check for dashboard URL: /resource/dashboard/:dashboardId
    const dashboardMatch = urlPath.match(/^\/resource\/dashboard\/(.+)$/);
    if (dashboardMatch) {
      return FindDashboardTabForUrl(tabs, dashboardMatch[1]);
    }

    // Check for artifact URL: /resource/artifact/:artifactId
    const artifactMatch = urlPath.match(/^\/resource\/artifact\/(.+)$/);
    if (artifactMatch) {
      const artifactId = artifactMatch[1];

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabArtifactId = (tabConfig['artifactId'] || tabConfig['recordId'] || tab.resourceRecordId) as string | undefined;

        return resourceType === 'artifacts' && tabArtifactId === artifactId;
      }) || null;
    }

    // Check for query URL: /resource/query/:queryId
    const queryMatch = urlPath.match(/^\/resource\/query\/(.+)$/);
    if (queryMatch) {
      const queryId = queryMatch[1];

      return tabs.find(tab => {
        const tabConfig = tab.configuration || {};
        const resourceType = (tabConfig['resourceType'] as string | undefined)?.toLowerCase();
        const tabQueryId = (tabConfig['queryId'] || tabConfig['recordId'] || tab.resourceRecordId) as string | undefined;

        return resourceType === 'queries' && tabQueryId === queryId;
      }) || null;
    }

    return null;
  }

  /**
   * Build a shareable resource URL from tab data.
   * Uses app.Path for cleaner URLs (e.g., /app/data-explorer instead of /app/Data%20Explorer)
   */
  private async buildResourceUrl(tab: WorkspaceTab): Promise<string | null> {
    const config = tab.configuration || {};
    const resourceType = (config['resourceType'] as string | undefined)?.toLowerCase();
    const recordId = tab.resourceRecordId;
    const appName = config['appName'] as string | undefined;
    const navItemName = config['navItemName'] as string | undefined;
    const queryParams = config['queryParams'] as Record<string, string> | undefined;
    const isAppDefault = config['isAppDefault'] as boolean | undefined;
    const tabAppId = tab.applicationId;

    // Helper to append query params to a URL, preserving any existing params
    const appendQP = (url: string, extra?: Record<string, string>): string => {
      const all = { ...(queryParams ?? {}), ...(extra ?? {}) };
      if (Object.keys(all).length === 0) return url;
      const separator = url.includes('?') ? '&' : '?';
      const params = new URLSearchParams(all);
      return `${url}${separator}${params.toString()}`;
    };

    // Extra query params a record tab's URL carries beyond the tab's own
    // queryParams (which appendQP already merges — that is where the
    // standard-form `form` param lives, MJ#4755): initial values for an
    // unsaved record.
    const recordQueryParams = (isNewRecord: boolean): Record<string, string> => {
      const nrv = isNewRecord ? EncodeNewRecordValuesForURL(config['NewRecordValues']) : undefined;
      return nrv ? { [NEW_RECORD_VALUES_QUERY_PARAM]: nrv } : {};
    };

    // Helper function to get app path for URL
    const getAppPath = (appIdOrName: string): string | null => {
      // First try by ID
      let app = this.appManager.GetAppById(appIdOrName);
      if (!app) {
        // Try by name
        app = this.appManager.GetAppByName(appIdOrName);
      }
      if (app) {
        // Prefer Path, fall back to Name for backwards compatibility
        return app.Path || app.Name;
      }
      return null;
    };

    // If this is an app nav item, build app-based URL
    if (appName && navItemName) {
      // Look up the app to get its Path
      const appPath = getAppPath(appName) || appName;
      let url = `/app/${encodeURIComponent(appPath)}/${encodeURIComponent(navItemName)}`;

      // Add query params if present
      if (queryParams && Object.keys(queryParams).length > 0) {
        const params = new URLSearchParams(queryParams);
        url += `?${params.toString()}`;
      }

      return url;
    }

    // If this is an app's default dashboard (no nav items), use app-level URL
    if (isAppDefault && appName) {
      const appPath = getAppPath(appName) || appName;
      return appendQP(`/app/${encodeURIComponent(appPath)}`);
    }

    // Fallback: If tab belongs to a non-system app but doesn't have appName/navItemName,
    // try to reconstruct the URL from the ApplicationId and tab title
    if (tabAppId && tabAppId !== '__explorer') {
      const app = this.appManager.GetAppById(tabAppId);
      if (app) {
        // Prefer Path, fall back to Name
        const appPath = app.Path || app.Name;
        const navItems = await app.GetNavItems();

        // If app has nav items, try to find the matching one
        // Filter out dynamic nav items - they're generated from tab state and shouldn't affect URL building
        const staticNavItems = navItems.filter(item => !(item as { isDynamic?: boolean }).isDynamic);
        if (staticNavItems.length > 0) {
          const driverClass = config['driverClass'] as string | undefined;

          // Match by DriverClass for Custom resources (more reliable than title matching)
          // or by ResourceType + RecordID for other resource types
          const navItem = staticNavItems.find(item => {
            if (item.ResourceType === 'Custom' && item.DriverClass && driverClass) {
              return item.DriverClass === driverClass;
            }
            // For non-Custom resources, match by ResourceType + RecordID
            if (item.ResourceType && item.RecordID) {
              return item.ResourceType.toLowerCase() === resourceType && UUIDsEqual(item.RecordID, recordId);
            }
            return false;
          });

          if (navItem) {
            let url = `/app/${encodeURIComponent(appPath)}/${encodeURIComponent(navItem.Label)}`;

            // Add query params if present
            if (queryParams && Object.keys(queryParams).length > 0) {
              const params = new URLSearchParams(queryParams);
              url += `?${params.toString()}`;
            }

            return url;
          }
          // No matching nav item found - fall through to orphan resource handling
        }

        // Handle apps with no static nav items that show a default dashboard (custom resource type)
        if (staticNavItems.length === 0 && (!resourceType || resourceType === 'custom')) {
          // App has zero static nav items AND this is not an orphan resource (no resourceType or custom)
          // Use app-level URL - this handles apps that only have a default dashboard
          return appendQP(`/app/${encodeURIComponent(appPath)}`);
        }
        // Fall through to orphan resource URL building below
      }
    }

    const entityName = (config['Entity'] || config['entity']) as string | undefined;
    const isDynamic = config['isDynamic'] as boolean | undefined;
    const extraFilter = (config['ExtraFilter'] || config['extraFilter']) as string | undefined;

    // For orphan resources (not tied to a specific nav item), use app-scoped URLs
    // Get the app path for the URL
    let appPath: string | null = null;
    if (tabAppId && tabAppId !== SYSTEM_APP_ID) {
      const app = this.appManager.GetAppById(tabAppId);
      if (app) {
        appPath = app.Path || app.Name;
      }
    }

    // If no app path found, try to use Home app as the default
    if (!appPath) {
      const homeApp = this.appManager.GetAppByName('Home');
      if (homeApp) {
        appPath = homeApp.Path || homeApp.Name;
      }
    }

    // Build app-scoped URLs (new pattern) if we have an app context
    if (appPath) {
      switch (resourceType) {
        case 'records':
          // /app/:appName/record/:entityName/:recordId
          // Unsaved records use the `new` sentinel so they can deeplink with NewRecordValues.
          if (entityName) {
            const isNewRecord = config['isNew'] === true || IsNewEntityRecordUrlId(recordId);
            const idSeg = isNewRecord ? NEW_ENTITY_RECORD_URL_ID : recordId;
            if (idSeg) {
              // recordId is a CompositeKey URL segment ("ID|<value>") — the '|' MUST be encoded.
              // Angular's UrlSerializer percent-encodes '|' to %7C in router.url, so if we embed it raw
              // here, `syncUrlWithWorkspace`'s `currentUrl !== newUrl` check is permanently true and can
              // drive a re-navigation loop (with onSameUrlNavigation:'reload'). The read side already
              // decodeURIComponent()s this segment, so encoding here keeps both sides consistent.
              return appendQP(
                `/app/${encodeURIComponent(appPath)}/record/${encodeURIComponent(entityName)}/${encodeURIComponent(idSeg)}`,
                recordQueryParams(isNewRecord),
              );
            }
          }
          break;

        case 'user views':
        case 'mj: user views':
          // Check if it's a dynamic view
          if (isDynamic || recordId === 'dynamic') {
            // /app/:appName/view/dynamic/:entityName?ExtraFilter=...&abv=...
            if (entityName) {
              const url = `/app/${encodeURIComponent(appPath)}/view/dynamic/${encodeURIComponent(entityName)}`;
              const extraParams: Record<string, string> = {};
              if (extraFilter) {
                extraParams['ExtraFilter'] = extraFilter;
              }
              const abv = (config['AlternateBaseView'] || config['alternateBaseView']) as string | undefined;
              if (abv) {
                extraParams['abv'] = abv;
              }
              return appendQP(url, extraParams);
            }
          } else if (recordId) {
            // /app/:appName/view/:viewId (saved view)
            return appendQP(`/app/${encodeURIComponent(appPath)}/view/${recordId}`);
          }
          break;

        case 'dashboards':
          // /app/:appName/dashboard/:dashboardId
          if (recordId) {
            return appendQP(`/app/${encodeURIComponent(appPath)}/dashboard/${recordId}`);
          }
          break;

        case 'artifacts':
          // /app/:appName/artifact/:artifactId
          if (recordId) {
            return appendQP(`/app/${encodeURIComponent(appPath)}/artifact/${recordId}`);
          }
          break;

        case 'queries':
          // /app/:appName/query/:queryId
          if (recordId) {
            return appendQP(`/app/${encodeURIComponent(appPath)}/query/${recordId}`);
          }
          break;

        case 'search results': {
          // /app/:appName/search/:searchInput?minRelevance=...&Entity=...
          const searchInput = config['SearchInput'] as string | undefined;
          if (searchInput) {
            let url = `/app/${encodeURIComponent(appPath)}/search/${encodeURIComponent(searchInput)}`;
            const searchParams = new URLSearchParams();
            if (entityName) {
              searchParams.set('Entity', entityName);
            }
            if (queryParams) {
              for (const [key, value] of Object.entries(queryParams)) {
                if (value != null) searchParams.set(key, value);
              }
            }
            if (searchParams.toString()) {
              url += `?${searchParams.toString()}`;
            }
            return url;
          }
          break;
        }
      }
    }

    // Fallback to legacy routes (for backward compatibility during transition)
    switch (resourceType) {
      case 'records':
        if (entityName) {
          const isNewRecord = config['isNew'] === true || IsNewEntityRecordUrlId(recordId);
          const idSeg = isNewRecord ? NEW_ENTITY_RECORD_URL_ID : recordId;
          if (idSeg) {
            // Encode the CompositeKey segment ('|' → %7C) to match Angular's serialized router.url and
            // the decodeURIComponent() on the read side — see the app-scoped 'records' case above.
            return appendQP(
              `/resource/record/${encodeURIComponent(entityName)}/${encodeURIComponent(idSeg)}`,
              recordQueryParams(isNewRecord),
            );
          }
        }
        break;

      case 'user views':
        if (isDynamic || recordId === 'dynamic') {
          if (entityName) {
            let url = `/resource/view/dynamic/${encodeURIComponent(entityName)}`;
            if (extraFilter) {
              url += `?ExtraFilter=${encodeURIComponent(extraFilter)}`;
            }
            return appendQP(url);
          }
        } else if (recordId) {
          return appendQP(`/resource/view/${recordId}`);
        }
        break;

      case 'dashboards':
        if (recordId) {
          return appendQP(`/resource/dashboard/${recordId}`);
        }
        break;

      case 'artifacts':
        if (recordId) {
          return appendQP(`/resource/artifact/${recordId}`);
        }
        break;

      case 'queries':
        if (recordId) {
          return appendQP(`/resource/query/${recordId}`);
        }
        break;

    }

    return null;
  }

  ngAfterViewInit(): void {
    // Layout initialization happens in TabContainerComponent
    this.tourHost?.AttachTourHostComponent(this.tourHostComponent);
  }

  public OnTourHostSessionChanged(): void {
    this.tourHost?.SyncFromTourHostComponent();
  }

  /**
   * Called when the first resource component finishes loading.
   * We accept subsequent calls to this method in ordre to ensure we are
   * not forever showing animation for loading - this can happen if there is
   * a race condition in components we DO NOT control, so while the naming
   * is intended to imply the goal it doesn't "hurt" to have this work this way
   */
  /**
   * True when the auth session is locked to a single application (e.g. a
   * magic-link session). The header hides app-switching chrome so the external
   * user stays within their scoped app. Data access is still enforced
   * server-side by the user's role; this is the UI-confinement layer.
   */
  public get AppSwitchingLocked(): boolean {
    return !!this.authBase.GetSessionScope()?.restrictedToApplicationId;
  }

  /** @deprecated Use {@link AppSwitchingLocked}. */
  public get appSwitchingLocked(): boolean {
    return this.AppSwitchingLocked;
  }

  OnFirstResourceLoadComplete(): void {
    this.waitingForFirstResource = false;
    this.Loading = false;
    this.stopLoadingAnimation();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnFirstResourceLoadComplete}. */
  onFirstResourceLoadComplete(): void {
    return this.OnFirstResourceLoadComplete();
  }

  /**
   * Start the loading message cycling animation.
   * Messages cycle every 2.5 seconds without repeating until all are used.
   * Colors change every 5 seconds (every 2nd message cycle).
   * For themed periods: use theme colors/gradients from the start.
   * For standard theme: keep MJ blue throughout (no color changes).
   * Animation is randomly selected from pulse, spin, and pulse-spin.
   * Theme is selected based on current date and user's browser locale.
   */
  private startLoadingAnimation(): void {
    // Select the appropriate theme based on date and locale
    this.activeTheme = getActiveTheme();

    // Reset state
    this.usedMessageIndices = [0]; // Mark first message as used
    this.usedGradientIndices = [];
    this.loadingMessageIndex = 0;
    this.messageCycleCount = 0;

    // Initialize display with first message and initial color/gradient
    this.initializeLoadingDisplay();

    // Initialize animation based on theme configuration
    this.initializeAnimationFromTheme();

    // Start the animation sequence (if there are multiple steps)
    this.startAnimationSequence();

    // Start cycling every 2.5 seconds
    this.loadingMessageInterval = setInterval(() => {
      this.cycleToNextMessage();
      this.cdr.detectChanges();
    }, this.messageIntervalMs);

    // Start the recovery reset timer - if loading hasn't completed after
    // the delay, offer the user an option to clear cached data and reload
    this.startLoadingResetTimer();
  }

  /**
   * Stop the loading message cycling animation.
   */
  private stopLoadingAnimation(): void {
    if (this.loadingMessageInterval) {
      clearInterval(this.loadingMessageInterval);
      this.loadingMessageInterval = null;
    }
    // Also clear any animation sequence timeout
    if (this.animationSequenceTimeout) {
      clearTimeout(this.animationSequenceTimeout);
      this.animationSequenceTimeout = null;
    }
    // Cancel the recovery reset timer since loading completed successfully
    this.cancelLoadingResetTimer();
  }

  /**
   * Start a timer that shows a recovery reset option if loading takes too long.
   * This helps users recover from stuck loading states caused by upgrades,
   * corrupted cache, or bad stored state.
   */
  private startLoadingResetTimer(): void {
    this.cancelLoadingResetTimer();
    this.loadingResetTimeout = setTimeout(() => {
      if (this.Loading) {
        this.ShowResetOption = true;
        this.cdr.detectChanges();
      }
    }, this.loadingResetDelayMs);
  }

  /**
   * Cancel the recovery reset timer.
   */
  private cancelLoadingResetTimer(): void {
    if (this.loadingResetTimeout) {
      clearTimeout(this.loadingResetTimeout);
      this.loadingResetTimeout = null;
    }
    this.ShowResetOption = false;
  }

  /**
   * Nuclear recovery: reset server-side workspace, clear all browser-side
   * cached data, and reload the page. This recovers from stuck loading states
   * caused by corrupted, stale, or incompatible workspace/tab data (e.g., after
   * a version upgrade that changes the workspace configuration schema).
   */
  async ResetApplication(): Promise<void> {
    try {
      // 1. Reset server-side workspace to a clean default configuration.
      //    This is the most common cause of stuck loading: stale tab configs
      //    from a previous version reference resources/driver classes that
      //    no longer exist or have changed format.
      await this.workspaceManager.ResetConfiguration();
    } catch (e) {
      console.warn('Error resetting workspace configuration:', e);
    }

    try {
      // 2. Clear localStorage
      localStorage.clear();

      // 3. Clear sessionStorage
      sessionStorage.clear();

      // 4. Delete all IndexedDB databases
      if (window.indexedDB?.databases) {
        window.indexedDB.databases().then(databases => {
          for (const db of databases) {
            if (db.name) {
              window.indexedDB.deleteDatabase(db.name);
            }
          }
        }).catch(() => {
          // databases() not supported in all browsers - proceed with reload
        });
      }
    } catch (e) {
      console.warn('Error during cache reset:', e);
    }

    // Give IndexedDB deletions a moment to initiate, then hard reload
    setTimeout(() => {
      location.reload();
    }, 100);
  }

  /**
   * Initialize the loading display with first message and initial color/gradient.
   * For themed periods, applies theme styling from the start.
   * For standard theme, keeps MJ blue throughout.
   */
  private initializeLoadingDisplay(): void {
    // Set first message
    this.CurrentLoadingText = this.activeTheme.Messages[0];

    if (this.activeTheme.StaticColors) {
      // Standard theme: keep MJ blue, no gradient
      this.CurrentLoadingColor = this.activeTheme.Colors[0];
      this.CurrentLoadingTextColor = '#757575'; // Default gray text
      this.CurrentLoadingGradient = null;
    } else {
      // Themed period: use theme colors and first gradient from the start
      this.CurrentLoadingColor = this.activeTheme.Colors[0];
      this.CurrentLoadingTextColor = this.activeTheme.Colors[0];

      // Set initial gradient if theme has gradients
      if (this.activeTheme.Gradients && this.activeTheme.Gradients.length > 0) {
        this.CurrentLoadingGradient = this.activeTheme.Gradients[0];
        this.usedGradientIndices = [0];
      } else {
        this.CurrentLoadingGradient = null;
      }
    }
  }

  /**
   * Cycle to the next loading message, avoiding repeats until all are used.
   * Colors change every colorChangeEveryNMessages cycles (5 seconds).
   * For standard theme, colors remain static.
   */
  private cycleToNextMessage(): void {
    const messages = this.activeTheme.Messages;
    this.messageCycleCount++;

    // If we've used all messages, reset the used list (but exclude current to avoid immediate repeat)
    if (this.usedMessageIndices.length >= messages.length) {
      this.usedMessageIndices = [this.loadingMessageIndex];
    }

    // Find a random unused message index
    const availableIndices = messages
      .map((_, i) => i)
      .filter(i => !this.usedMessageIndices.includes(i));

    if (availableIndices.length > 0) {
      const randomIndex = availableIndices[Math.floor(Math.random() * availableIndices.length)];
      this.usedMessageIndices.push(randomIndex);
      this.loadingMessageIndex = randomIndex;

      // Update the message
      this.CurrentLoadingText = this.activeTheme.Messages[randomIndex];

      // Check if it's time to change colors (every 2nd message = every 5 seconds)
      // But only for non-static themes
      if (!this.activeTheme.StaticColors && this.messageCycleCount % this.colorChangeEveryNMessages === 0) {
        this.cycleToNextColor();
      }
    }
  }

  /**
   * Cycle to the next color/gradient from the theme.
   * Alternates through gradients if available.
   */
  private cycleToNextColor(): void {
    // Cycle to next gradient if available
    if (this.activeTheme.Gradients && this.activeTheme.Gradients.length > 0) {
      const gradients = this.activeTheme.Gradients;

      // If we've used all gradients, reset (but exclude current to avoid immediate repeat)
      if (this.usedGradientIndices.length >= gradients.length) {
        const lastUsed = this.usedGradientIndices[this.usedGradientIndices.length - 1];
        this.usedGradientIndices = [lastUsed];
      }

      // Find next gradient (simple rotation for gradients)
      const currentIndex = this.usedGradientIndices[this.usedGradientIndices.length - 1] ?? -1;
      const nextIndex = (currentIndex + 1) % gradients.length;
      this.usedGradientIndices.push(nextIndex);
      this.CurrentLoadingGradient = gradients[nextIndex];
    }

    // Also cycle text color through theme colors
    const colors = this.activeTheme.Colors;
    if (colors.length > 1) {
      // Get a random color from the theme for text
      const randomIndex = Math.floor(Math.random() * colors.length);
      this.CurrentLoadingColor = colors[randomIndex];
      this.CurrentLoadingTextColor = colors[randomIndex];
    }
  }

  /**
   * Initialize animation configuration from the current theme.
   * Converts the theme's animation config (string or array) to a normalized sequence.
   */
  private initializeAnimationFromTheme(): void {
    this.currentAnimationIndex = 0;

    const themeAnimations = this.activeTheme.Animations;

    if (!themeAnimations) {
      // No animation config - use random selection for non-standard themes
      if (this.activeTheme.id === 'standard') {
        // Standard theme defaults to pulse only
        this.animationSequence = [{ Type: 'pulse' }];
      } else {
        // Random selection for themed holidays without explicit config
        const randomType = this.allAnimationTypes[
          Math.floor(Math.random() * this.allAnimationTypes.length)
        ];
        this.animationSequence = [{ Type: randomType }];
      }
    } else if (typeof themeAnimations === 'string') {
      // Single animation type specified
      this.animationSequence = [{ Type: themeAnimations }];
    } else {
      // Array of animation steps
      this.animationSequence = themeAnimations;
    }

    // Set initial animation
    if (this.animationSequence.length > 0) {
      this.CurrentLoadingAnimation = this.animationSequence[0].Type;
    }
  }

  /**
   * Start the animation sequence, scheduling transitions between animation steps.
   */
  private startAnimationSequence(): void {
    // Clear any existing timeout
    if (this.animationSequenceTimeout) {
      clearTimeout(this.animationSequenceTimeout);
      this.animationSequenceTimeout = null;
    }

    this.currentAnimationIndex = 0;
    this.scheduleNextAnimationStep();
  }

  /**
   * Schedule the transition to the next animation step based on current step's duration.
   */
  private scheduleNextAnimationStep(): void {
    if (this.animationSequence.length <= 1) {
      // Only one step - no transitions needed
      return;
    }

    const currentStep = this.animationSequence[this.currentAnimationIndex];
    const durationMs = currentStep.DurationMs;

    // If no duration specified (or 0), this step runs indefinitely
    if (!durationMs || durationMs <= 0) {
      return;
    }

    // Schedule transition to next step
    this.animationSequenceTimeout = setTimeout(() => {
      this.transitionToNextAnimation();
    }, durationMs);
  }

  /**
   * Transition to the next animation in the sequence.
   */
  private transitionToNextAnimation(): void {
    this.currentAnimationIndex++;

    if (this.currentAnimationIndex >= this.animationSequence.length) {
      // Sequence complete - stay on last animation
      return;
    }

    const nextStep = this.animationSequence[this.currentAnimationIndex];
    this.CurrentLoadingAnimation = nextStep.Type;
    this.cdr.detectChanges();

    // Schedule the next transition if this step has a duration
    this.scheduleNextAnimationStep();
  }

  ngOnDestroy(): void {
    this.chatWarmup?.unsubscribe();
    this.stopLoadingAnimation();
    this.subscriptions.forEach(sub => sub.unsubscribe());
    this.layoutManager.Destroy();

    // Clean up user menu & desktop companion sync
    this.userMenu?.Destroy();
    this.desktopCompanionSync?.Stop();
    this.desktopCompanionUser$?.complete();
    if (this.presenceHeartbeatTimer) {
      clearInterval(this.presenceHeartbeatTimer);
      this.presenceHeartbeatTimer = null;
    }
    if (this.presenceCleanupFns) {
      for (const cleanup of this.presenceCleanupFns) {
        cleanup();
      }
      this.presenceCleanupFns.length = 0;
    }
    if (this.recentlyClosedDesktopTabs) {
      this.recentlyClosedDesktopTabs.length = 0;
    }
    this.lastDesktopNavDispatch = null;
    this.shellLayoutGeneration++;
    this.regionApp = null;
    this.regionNavState?.Stop();
    this.TabStripHidden = false;
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Inputs for the mounted regions. Memoized: the same object comes back until a value in the
   * context changes, so NgComponentOutlet only pushes a new Shell input when there is one.
   */
  public get RegionInputs(): Record<string, unknown> | undefined {
    const app = this.regionApp;
    if (!app || (!this.TopRegionType && !this.BottomRegionType)) {
      return undefined;
    }
    const next = this.buildRegionContext(app);
    if (!this.regionContext || !this.regionInputs || !regionContextsEqual(this.regionContext, next) || this.regionInputs['Provider'] !== this.Provider) {
      this.regionContext = next;
      this.regionInputs = { Shell: next, Provider: this.Provider };
    }
    return this.regionInputs;
  }

  /**
   * Applies the active application's shell layout: which regions are mounted and whether the
   * workspace tab strip shows. Stock for an application that returns null, and for no
   * application at all (the zero-grant view).
   */
  private async applyShellLayout(app: BaseApplication | null, focusWasInChrome = false): Promise<void> {
    const hadPendingFocus = this.pendingChromeFocusMove;
    this.pendingChromeFocusMove = false;
    const generation = ++this.shellLayoutGeneration;
    const resolved = await ResolveAppShellLayout(app);
    if (generation !== this.shellLayoutGeneration) {
      return; // a newer application switch owns the chrome now
    }
    const chromeChanges = resolved.TopRegionType !== this.TopRegionType || resolved.BottomRegionType !== this.BottomRegionType;
    const tabStripChanges = resolved.TabStripHidden !== this.TabStripHidden;
    const hasRegion = !!(resolved.TopRegionType || resolved.BottomRegionType);
    const activeElement = typeof document !== 'undefined' ? document.activeElement : null;
    const moveFocus = chromeChanges && (focusWasInChrome || hadPendingFocus || IsFocusInSwappableChrome(activeElement));

    if (resolved.TopRegionType && !this.TopRegionType) {
      this.closeStockHeaderSurfaces();
    }
    this.TopRegionType = resolved.TopRegionType;
    this.BottomRegionType = resolved.BottomRegionType;
    this.TabStripHidden = resolved.TabStripHidden;
    this.regionApp = hasRegion ? app : null;
    this.resetRegionNavState(hasRegion ? app : null);
    if (!chromeChanges && !tabStripChanges && !hasRegion) {
      return; // stock to stock: nothing to repaint
    }
    this.cdr.detectChanges();
    this.finishChromeSwap(moveFocus);
  }

  /** The stock header is leaving the page: close what only it can close. */
  private closeStockHeaderSurfaces(): void {
    this.MobileNavOpen = false;
    this.UserMenuVisible = false;
    this.ActivityOpen = false;
    this.IsSearchOpen = false;
  }

  private resetRegionNavState(app: BaseApplication | null): void {
    this.regionNavState?.Stop();
    this.regionNavState = null;
    this.regionContext = null;
    this.regionInputs = null;
    if (!app) {
      return;
    }
    const shared = this.sharedService ?? SharedService.Instance ?? null;
    this.regionNavState = new AppShellNavState(app, this.workspaceManager, shared, () => this.cdr.detectChanges());
    this.regionNavState.Start();
  }

  /** After a chrome swap: never lose focus, and in dev mode check the regions' landmarks. */
  private finishChromeSwap(moveFocus: boolean): void {
    if (typeof document === 'undefined') {
      return;
    }
    if (moveFocus) {
      document.getElementById('mj-main-content')?.focus();
    }
    if (!isDevMode()) {
      return;
    }
    const problems = FindRegionLandmarkProblems(
      document.querySelector('.shell-region-top'),
      document.querySelector('.shell-region-bottom')
    );
    for (const problem of problems) {
      LogError(`Application "${this.regionApp?.Name ?? this.ActiveApp?.Name ?? ''}" shell layout: ${problem}`);
    }
  }

  private buildRegionContext(app: BaseApplication): AppShellContext {
    const flags = this.ChromeFlags;
    const canShowAppSwitcher = !this.AppSwitchingLocked && flags.appSwitcher;
    const canShowNavBarApps = !this.AppSwitchingLocked && flags.navBarApps;
    const canSwitchApps = canShowAppSwitcher || canShowNavBarApps;
    return {
      ActiveApp: app,
      NavItems: this.regionNavState?.NavItems ?? EMPTY_NAV_ITEMS,
      ActiveNavItem: this.regionNavState?.ActiveNavItem ?? null,
      UserName: this.userName,
      UserEmail: this.UserEmail,
      UserImageURL: this.UserImageURL,
      ChromeFlags: flags,
      CanShowAppSwitcher: canShowAppSwitcher,
      CanShowNavBarApps: canShowNavBarApps,
      UnreadNotificationCount: this.UnreadNotificationCount,
      NavigateToNavItem: (item, forceNewTab = false) => this.navigateToNavItem(item, forceNewTab),
      SwitchToApp: appId => (canSwitchApps ? this.OnAppSwitch(appId) : Promise.resolve()),
      OpenSearch: () => this.OnHeaderSearchClick(),
      OpenNotifications: () => {
        if (!flags.notifications) {
          return;
        }
        if (this.navigationService?.CheckBeforeNavigate && !this.navigationService.CheckBeforeNavigate({
          Kind: 'user-menu',
          Label: 'notifications'
        })) {
          return;
        }
        this.showNotifications();
      },
      GetUserMenuElements: () => this.GetVisibleUserMenuElements(),
      InvokeUserMenuItem: itemId => this.OnUserMenuItemClick(itemId),
      SignOut: () => this.OnLogout(),
    };
  }

  /**
   * Handle app switch from app switcher
   */
  private activeAppSwitchSeq = 0;

  async OnAppSwitch(appId: string): Promise<void> {
    const app = this.appManager.GetAppById(appId);
    if (!app) {
      // Get app info from all system apps to show the name
      const systemApp = this.appManager.GetAllSystemApps().find(a => UUIDsEqual(a.ID, appId));
      const appName = systemApp?.Name || 'this application';

      // Show "Add Application?" dialog
      if (this.AppAccessDialog) {
        this.AppAccessDialog.show({
          type: 'not_installed',
          appName: appName,
          appId: appId
        });
      }
      return;
    }

    const navHandle = this.navigationService?.BeginBeforeNavigate
      ? this.navigationService.BeginBeforeNavigate({
          Kind: 'nav-item',
          AppId: appId,
          Label: app.Name,
        })
      : this.navigationService?.CheckBeforeNavigate
        ? {
            Allowed: this.navigationService.CheckBeforeNavigate({
              Kind: 'nav-item',
              AppId: appId,
              Label: app.Name,
            }),
            IsStale: () => false,
          }
        : null;
    if (navHandle && !navHandle.Allowed) {
      return;
    }
    const isStaleSwitch = (): boolean => Boolean(navHandle?.IsStale());

    // Remember if focus came from chrome (or just dropped to body when AppSwitcher closed
    // its launcher modal before emitting AppSelected) so a chrome swap moves focus to main.
    if (!this.Loading && typeof document !== 'undefined') {
      const active = document.activeElement;
      if (active === document.body || IsFocusInSwappableChrome(active)) {
        this.pendingChromeFocusMove = true;
      }
    }

    // Clear the system tab flag since we're switching to a real app
    this.IsViewingSystemTab = false;

    // Show loading indicator in app switcher
    const switchSeq = (this.activeAppSwitchSeq ?? 0) + 1;
    this.activeAppSwitchSeq = switchSeq;
    const previousAppId = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp()?.ID : undefined;
    this.LoadingAppId = appId;
    this.cdr.detectChanges();

    try {
      // Preflight default tab BEFORE SetActiveApp when the destination app has no open tabs yet so
      // a null CreateDefaultTab() (even under overlapping switches) never leaves activeApp pointing
      // at an app with no visible tab.
      let preflightDefaultTab: Awaited<ReturnType<BaseApplication['CreateDefaultTab']>> | undefined;
      if (this.workspaceManager.GetAppTabs(appId).length === 0) {
        preflightDefaultTab = await app.CreateDefaultTab();
        if (!preflightDefaultTab || isStaleSwitch() || !this.appManager.GetAppById(appId)) {
          return;
        }
      }

      await this.appManager.SetActiveApp(appId);
      const activeAfterSwitch = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null;
      if (
        isStaleSwitch() ||
        !this.appManager.GetAppById(appId) ||
        (typeof this.appManager.GetActiveApp === 'function' && (!activeAfterSwitch || !UUIDsEqual(activeAfterSwitch.ID, appId)))
      ) {
        return;
      }

      // Get the default nav item for this app (if any)
      const navItems = await app.GetNavItems();
      if (isStaleSwitch() || !this.appManager.GetAppById(appId)) {
        return;
      }
      const defaultNavItem = navItems.find(item => item.isDefault);

      // Check if app has any tabs
      const appTabs = this.workspaceManager.GetAppTabs(appId);

      if (appTabs.length === 0) {
        // No tabs - create default tab (reusing preflight result when already resolved)
        const defaultTab = preflightDefaultTab !== undefined ? preflightDefaultTab : await app.CreateDefaultTab();
        if (isStaleSwitch() || !this.appManager.GetAppById(appId)) {
          return;
        }
        if (defaultTab) {
          this.workspaceManager.OpenTab(defaultTab, app.GetColor());
        } else if (previousAppId && !UUIDsEqual(previousAppId, appId)) {
          await this.appManager.SetActiveApp(previousAppId);
        }
      } else if (defaultNavItem) {
        // App has tabs AND has a default nav item - try to find/create tab for default nav item
        // This ensures clicking the app icon always goes to the "home" of that app
        const defaultNavItemTab = this.findTabForDefaultNavItem(appTabs, defaultNavItem);

        if (defaultNavItemTab) {
          // Found existing tab for default nav item - activate it
          this.workspaceManager.SetActiveTab(defaultNavItemTab.id);
          const resourceUrl = await this.buildResourceUrl(defaultNavItemTab);
          if (isStaleSwitch()) {
            return;
          }
          if (resourceUrl) {
            this.router.navigateByUrl(resourceUrl);
          }
        } else {
          // No tab for default nav item - create one via NavigationService without re-emitting BeforeNavigate$
          this.navigationService.OpenNavItem(appId, defaultNavItem, app.GetColor(), { skipBeforeNavigate: true });
        }
      } else {
        // App has existing tabs but no default nav item - activate the first one
        const firstTab = appTabs[0];
        this.workspaceManager.SetActiveTab(firstTab.id);

        // The workspace configuration subscription will trigger URL sync
        // but we can also manually trigger it here to ensure immediate update
        const resourceUrl = await this.buildResourceUrl(firstTab);
        if (isStaleSwitch()) {
          return;
        }
        if (resourceUrl) {
          this.router.navigateByUrl(resourceUrl);
        }
      }
    } finally {
      // Clear loading indicator only if this exact switch operation is still the latest
      if (this.activeAppSwitchSeq === switchSeq) {
        this.pendingChromeFocusMove = false;
        this.LoadingAppId = null;
        this.cdr.detectChanges();
      }
    }
  }

  /** @deprecated Use {@link OnAppSwitch}. */
  async onAppSwitch(appId: string): Promise<void> {
    return this.OnAppSwitch(appId);
  }

  /**
   * Find an existing tab that matches the default nav item
   */
  private findTabForDefaultNavItem(tabs: WorkspaceTab[], defaultNavItem: NavItem): WorkspaceTab | null {
    return tabs.find(tab => {
      const config = tab.configuration || {};

      // For Custom resource type, match by DriverClass
      if (defaultNavItem.ResourceType === 'Custom' && defaultNavItem.DriverClass) {
        return config['driverClass'] === defaultNavItem.DriverClass ||
               config['resourceTypeDriverClass'] === defaultNavItem.DriverClass;
      }

      // For other resource types, match by navItemName or by ResourceType + RecordID
      if (config['navItemName'] === defaultNavItem.Label) {
        return true;
      }

      if (defaultNavItem.ResourceType && defaultNavItem.RecordID) {
        const tabResourceType = (config['resourceType'] as string)?.toLowerCase();
        const tabRecordId = config['recordId'] || tab.resourceRecordId;
        return tabResourceType === defaultNavItem.ResourceType.toLowerCase() &&
               tabRecordId === defaultNavItem.RecordID;
      }

      return false;
    }) || null;
  }

  /**
   * Handle Nav Bar app icon click (single click switches to app)
   */
  OnNavBarAppClick(app: BaseApplication, event: MouseEvent): void {
    // If shift key is held and shift-click new-tab is allowed, force new tab
    if (event.shiftKey && this.chromeFlags.shiftClickOpensNewTab) {
      this.openNavBarAppInNewTab(app);
    } else {
      this.OnAppSwitch(app.ID);
    }
  }

  /** @deprecated Use {@link OnNavBarAppClick}. */
  onNavBarAppClick(app: BaseApplication, event: MouseEvent): void {
    return this.OnNavBarAppClick(app, event);
  }

  /**
   * Handle Nav Bar app icon double-click (opens in new tab)
   */
  OnNavBarAppDblClick(app: BaseApplication, event: MouseEvent): void {
    event.preventDefault();
    this.openNavBarAppInNewTab(app);
  }

  /** @deprecated Use {@link OnNavBarAppDblClick}. */
  onNavBarAppDblClick(app: BaseApplication, event: MouseEvent): void {
    return this.OnNavBarAppDblClick(app, event);
  }

  /**
   * Open a nav bar app's default content in a new tab
   */
  private async openNavBarAppInNewTab(app: BaseApplication): Promise<void> {
    const navHandle = this.navigationService?.BeginBeforeNavigate
      ? this.navigationService.BeginBeforeNavigate({
          Kind: 'nav-item',
          AppId: app.ID,
          Label: app.Name,
        })
      : this.navigationService?.CheckBeforeNavigate
        ? {
            Allowed: this.navigationService.CheckBeforeNavigate({
              Kind: 'nav-item',
              AppId: app.ID,
              Label: app.Name,
            }),
            IsStale: () => false,
          }
        : null;
    if (navHandle && !navHandle.Allowed) {
      return;
    }
    const isStaleSwitch = (): boolean => Boolean(navHandle?.IsStale());
    // Create the default tab for this app with forceNewTab
    const tabRequest = await app.CreateDefaultTab();
    if (isStaleSwitch() || !this.appManager.GetAppById(app.ID)) {
      return;
    }
    if (tabRequest) {
      // Set the app as active first if it isn't already
      if (!UUIDsEqual(this.ActiveApp?.ID, app.ID)) {
        await this.appManager.SetActiveApp(app.ID);
        const activeAfterSwitch = typeof this.appManager.GetActiveApp === 'function' ? this.appManager.GetActiveApp() : null;
        if (
          isStaleSwitch() ||
          !this.appManager.GetAppById(app.ID) ||
          (typeof this.appManager.GetActiveApp === 'function' && (!activeAfterSwitch || !UUIDsEqual(activeAfterSwitch.ID, app.ID)))
        ) {
          return;
        }
      }

      // Open in new tab by adding to workspace
      this.workspaceManager.OpenTab(tabRequest, app.GetColor());
    }
  }

  /**
   * Opens a nav item from a shell region, passing explicit `forceNewTab` directly
   * so it is not suppressed when `shiftClickOpensNewTab` is false.
   */
  private navigateToNavItem(item: NavItem, forceNewTab: boolean): void {
    if (!this.ActiveApp) {
      return;
    }

    this.CloseMobileNav();
    this.navigationService.OpenNavItem(
      this.ActiveApp.ID,
      item,
      this.ActiveApp.GetColor(),
      { forceNewTab }
    );
  }

  /**
   * Handle navigation item click with shift-key detection
   */
  OnNavItemClick(event: NavItemClickEvent): void {
    if (!this.ActiveApp) {
      return;
    }

    const { item, shiftKey } = event;

    // Close mobile nav if open. Routed through closeMobileNav() rather than setting the flag
    // directly so focus does not get dropped to <body> when the drawer goes inert — tapping a
    // nav item is the most common way the drawer closes on a phone.
    this.CloseMobileNav();

    // Use NavigationService with forceNewTab option if shift was pressed and enabled by chrome policy
    this.navigationService.OpenNavItem(
      this.ActiveApp.ID,
      item,
      this.ActiveApp.GetColor(),
      { forceNewTab: shiftKey && this.chromeFlags.shiftClickOpensNewTab }
    );
  }

  /** @deprecated Use {@link OnNavItemClick}. */
  onNavItemClick(event: NavItemClickEvent): void {
    return this.OnNavItemClick(event);
  }

  /**
   * Handle dismiss of a dynamic nav item (remove from recent stack)
   */
  OnNavItemDismiss(item: NavItem): void {
    if (!this.ActiveApp) {
      return;
    }

    // Delegate to HomeApplication's RemoveDynamicNavItem if available
    const appWithRemove = this.ActiveApp as BaseApplication & {
      RemoveDynamicNavItem?: (item: NavItem) => void;
    };
    if (typeof appWithRemove.RemoveDynamicNavItem === 'function') {
      appWithRemove.RemoveDynamicNavItem(item);
    }
  }

  /** @deprecated Use {@link OnNavItemDismiss}. */
  onNavItemDismiss(item: NavItem): void {
    return this.OnNavItemDismiss(item);
  }

  /**
   * Toggle mobile navigation drawer
   */
  ToggleMobileNav(): void {
    this.MobileNavOpen = !this.MobileNavOpen;
    if (!this.MobileNavOpen) {
      this.returnFocusFromMobileNav();
    }
  }

  /** @deprecated Use {@link ToggleMobileNav}. */
  toggleMobileNav(): void {
    return this.ToggleMobileNav();
  }

  /**
   * Close mobile navigation drawer
   */
  CloseMobileNav(): void {
    if (this.MobileNavOpen) {
      this.MobileNavOpen = false;
      this.returnFocusFromMobileNav();
    }
  }

  /** @deprecated Use {@link CloseMobileNav}. */
  closeMobileNav(): void {
    return this.CloseMobileNav();
  }

  /**
   * When the drawer closes it becomes `inert`, which drops focus to <body> if focus was
   * inside it — the user's place in the page is gone and the next Tab restarts at the top.
   * Hand focus back to the control that opened it instead. No-op when focus was elsewhere
   * (e.g. the drawer was closed from a keyboard shortcut while the user was in the content).
   */
  private returnFocusFromMobileNav(): void {
    const drawer = this.MobileNavDrawer?.nativeElement;
    const active = document.activeElement;
    if (!drawer || !active || !drawer.contains(active)) {
      return;
    }
    this.MobileNavToggle?.nativeElement.focus();
  }

  /**
   * Accessible name for the avatar button. The name must never depend on the avatar image
   * rendering — a Gravatar CORS failure drops to the icon fallback, and an icon carries no
   * name of its own — so it is set on the BUTTON and falls back to a generic label before
   * the user record has loaded.
   */
  get AvatarAriaLabel(): string {
    return this.userName ? `Account: ${this.userName}` : 'Account';
  }

  /** @deprecated Use {@link AvatarAriaLabel}. */
  get avatarAriaLabel(): string {
    return this.AvatarAriaLabel;
  }

  /**
   * Skip link target handoff (WCAG 2.4.1). Focus is moved programmatically rather than left
   * to the browser's fragment navigation: the shell's main region is a Golden Layout host,
   * and letting the URL hash change here would collide with the deep-link/tab restore path.
   */
  SkipToMainContent(event: Event): void {
    event.preventDefault();
    const main = document.getElementById('mj-main-content');
    if (!main) {
      return;
    }
    main.focus();
    main.scrollIntoView({ block: 'start' });
  }

  /** @deprecated Use {@link SkipToMainContent}. */
  skipToMainContent(event: Event): void {
    return this.SkipToMainContent(event);
  }

  private removeUserMenuOutsideListener: (() => void) | null = null;

  /**
   * Toggle user menu visibility
   */
  ToggleUserMenu(event: Event): void {
    event.stopPropagation();
    this.ToursMenuOpen = false;
    this.clearUserMenuOutsideListener();
    this.UserMenuVisible = !this.UserMenuVisible;

    if (this.UserMenuVisible) {
      this.ActivityOpen = false;
      // Close menu when clicking outside .user-menu. CAPTURE phase so clicks whose
      // bubbling something stopped (e.g. the origin crumb's GL-focus
      // stoppers) still dismiss the menu, while clicks inside .user-menu reach their item handler.
      const closeHandler = (clickEvent: Event) => {
        const target = clickEvent.target as HTMLElement | null;
        if (target?.closest?.('.user-menu')) {
          return;
        }
        this.UserMenuVisible = false;
        this.clearUserMenuOutsideListener();
        this.cdr.markForCheck();
      };
      this.removeUserMenuOutsideListener = () => {
        document.removeEventListener('click', closeHandler, true);
      };
      setTimeout(() => {
        if (this.UserMenuVisible && this.removeUserMenuOutsideListener) {
          document.addEventListener('click', closeHandler, true);
        }
      }, 0);
    }
  }

  private clearUserMenuOutsideListener(): void {
    if (this.removeUserMenuOutsideListener) {
      this.removeUserMenuOutsideListener();
      this.removeUserMenuOutsideListener = null;
    }
  }

  /** @deprecated Use {@link ToggleUserMenu}. */
  toggleUserMenu(event: Event): void {
    return this.ToggleUserMenu(event);
  }

  /**
   * Initialize the user menu plugin system
   */
  private async initializeUserMenu(): Promise<void> {
    // Get the highest priority user menu implementation via ClassFactory
    this.userMenu = await MJGlobal.Instance.ClassFactory.CreateInstanceAsync<BaseUserMenu>(BaseUserMenu);

    if (!this.userMenu) {
      console.error('No user menu implementation found');
      return;
    }

    // Initialize developer mode service
    if (this.userEntity) {
      await this.DeveloperModeService.Initialize(this.userEntity);
    }

    // Check org-level feedback kill switch (defaults to enabled on error)
    const feedbackEnabled = await this.feedbackService.IsEnabled();

    // Build context for the menu
    const context: UserMenuContext = {
      user: this.ProviderToUse.CurrentUser,
      userEntity: this.userEntity!,
      shell: this as unknown as Record<string, unknown>,
      viewContainerRef: this.viewContainerRef,
      isDeveloper: this.DeveloperModeService.IsDeveloper,
      developerModeEnabled: this.DeveloperModeService.IsEnabled,
      currentApplication: this.ActiveApp as unknown as ApplicationInfoRef | null,
      workspaceManager: this.workspaceManager,
      authService: this.authBase,
      pinService: this.homePinService,
      // Legacy hook retained for plugin compatibility — no-op now that the
      // multi-tab Settings dialog has been replaced by the Identity Card flow.
      openSettings: () => { /* deprecated; profile menu item now emits 'profile' */ },
      themePreference: this.themeService.Preference,
      availableThemes: this.themeService.AvailableThemes,
      appliedTheme: this.themeService.AppliedTheme,
      feedbackEnabled,
      showAdminMenuItems: this.ShowAdminMenuItems,
      canImpersonate: this.impersonationService?.CanImpersonate ?? false,
      isImpersonating: this.impersonationService?.IsImpersonating ?? false,
      isDesktopHost: this.IsDesktopHost,
      switchWorkspace: () => this.desktopShell?.SwitchWorkspace() ?? Promise.resolve(false),
      manageWorkspaces: () => this.desktopShell?.ManageWorkspaces() ?? Promise.resolve(false),
      checkForUpdates: async () => {
        await this.desktopShell?.CheckForUpdates();
      }
    };

    // Initialize menu
    await this.userMenu.Initialize(context);

    // Get initial menu elements
    this.refreshMenuElements();

    // Subscribe to developer mode changes to refresh menu
    this.DeveloperModeService.IsEnabled$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(() => {
      // Update context and refresh menu
      if (this.userMenu) {
        this.userMenu.UpdateContext({
          developerModeEnabled: this.DeveloperModeService.IsEnabled
        });
      }
      this.refreshMenuElements();
      this.cdr.detectChanges();
    });

    // Subscribe to theme preference changes to refresh menu
    this.themeService.Preference$.pipe(
      takeUntil(this.destroy$)
    ).subscribe((pref) => {
      if (this.userMenu) {
        this.userMenu.UpdateContext({
          themePreference: pref,
          availableThemes: this.themeService.AvailableThemes,
          appliedTheme: this.themeService.AppliedTheme
        });
      }
      this.refreshMenuElements();
      this.cdr.detectChanges();
    });

    // Subscribe to user impersonation capability & active session changes
    if (this.impersonationService) {
      this.impersonationService.State$.pipe(
        takeUntil(this.destroy$)
      ).subscribe((state) => {
        if (this.userMenu) {
          this.userMenu.UpdateContext({
            canImpersonate: state.canImpersonate,
            isImpersonating: state.activeTarget !== null
          });
        }
        this.refreshMenuElements();
        this.cdr.detectChanges();
      });
      void this.impersonationService.CheckCanImpersonate();
    }
  }

  /**
   * Refresh the user menu elements from the menu instance
   */
  private refreshMenuElements(): void {
    if (this.userMenu) {
      this.UserMenuElements = this.userMenu.GetMenuElements();
    }
  }

  /**
   * Handle user menu item click
   */
  async OnUserMenuItemClick(itemId: string): Promise<void> {
    if (!this.userMenu) return;
    this.clearUserMenuOutsideListener();

    if (itemId === 'tours-and-help') {
      this.OpenToursFromMenu();
      return;
    }

    if (!this.ShowAdminMenuItems) {
      const targetItem = this.userMenu.GetMenuItems().find(i => i.id === itemId);
      if (targetItem && (targetItem.adminOnly || targetItem.developerOnly)) {
        return;
      }
    }

    if (this.navigationService?.CheckBeforeNavigate && !this.navigationService.CheckBeforeNavigate({
      Kind: 'user-menu',
      Label: itemId
    })) {
      return;
    }

    const result = await this.userMenu.HandleItemClick(itemId);

    // Handle special signals from menu handlers
    if (result.message?.startsWith('select-theme-')) {
      const themeId = result.message.substring('select-theme-'.length);
      await this.themeService.SetTheme(themeId);
      // Explicitly update context after SetTheme completes, then fall through
      // to the standard refresh below (subscription also refreshes, but this
      // guarantees the menu updates even if the subscription's detectChanges
      // runs at an awkward point in Angular's change detection cycle)
      if (this.userMenu) {
        this.userMenu.UpdateContext({
          themePreference: this.themeService.Preference,
          availableThemes: this.themeService.AvailableThemes,
          appliedTheme: this.themeService.AppliedTheme
        });
      }
    }

    if (result.message === 'reset-layout') {
      await this.OnResetLayout();
      return;
    }

    if (result.message === 'pin-to-home') {
      // Close menu and show overlay immediately before any async work
      this.UserMenuVisible = false;
      this.refreshMenuElements();
      this.showPinProgress('Pinning...');
      // Let the UI render the overlay before starting the work
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      try {
        await this.handlePinToHome();
      } catch (err) {
        LogError(err);
      } finally {
        // Always clear the overlay — otherwise a failure (or a slow thumbnail
        // capture) would leave the "Pinning..." spinner stuck on screen.
        this.hidePinProgress();
      }
      return;
    }

    if (result.message === 'sharing-center') {
      this.UserMenuVisible = false;
      this.userSharingCenterDialogService.open(this.viewContainerRef);
      return;
    }

    if (result.message === 'submit-feedback') {
      this.UserMenuVisible = false;
      this.ShowFeedbackDialog();
      return;
    }

    if (result.message === 'diagnostic-bundle') {
      this.UserMenuVisible = false;
      this.ShowDiagnosticBundleDialog();
      return;
    }

    if (result.message === 'about') {
      this.UserMenuVisible = false;
      this.aboutDialogService.open(this.viewContainerRef, {
        avatarUrl: this.UserImageURL || null,
        avatarIconClass: this.UserIconClass || null,
        onReportProblem: () => this.ShowDiagnosticBundleDialog()
      });
      return;
    }

    if (result.message === 'profile') {
      this.UserMenuVisible = false;
      this.profileDialogService.open(this.viewContainerRef, {
        avatarUrl: this.UserImageURL || null,
        avatarIconClass: this.UserIconClass || null
      });
      return;
    }

    if (result.message === 'tours-and-help') {
      this.OpenToursFromMenu();
      return;
    }

    if (result.message === 'view-as-user') {
      this.UserMenuVisible = false;
      this.impersonationService?.OpenDialog();
      return;
    }

    if (result.message === 'exit-impersonation') {
      this.UserMenuVisible = false;
      await this.impersonationService?.ExitImpersonation();
      return;
    }

    if (result.closeMenu) {
      this.UserMenuVisible = false;
    }

    // Refresh menu elements (some items may have changed state)
    this.refreshMenuElements();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnUserMenuItemClick}. */
  async onUserMenuItemClick(itemId: string): Promise<void> {
    return this.OnUserMenuItemClick(itemId);
  }

  /**
   * Whether the currently applied theme is dark (used by the toggle switch in the template)
   */
  get IsDarkMode(): boolean {
    const theme = this.themeService.GetThemeDefinition(this.themeService.AppliedTheme);
    return theme?.BaseTheme === 'dark';
  }

  /**
   * Get user menu options for template
   */
  GetUserMenuOptions() {
    return this.userMenu?.GetOptions();
  }

  /** @deprecated Use {@link GetUserMenuOptions}. */
  getUserMenuOptions() {
    return this.GetUserMenuOptions();
  }

  /**
   * Get user display info for template
   */
  GetUserDisplayInfo() {
    return this.userMenu?.GetUserDisplayInfo();
  }

  /** @deprecated Use {@link GetUserDisplayInfo}. */
  getUserDisplayInfo() {
    return this.GetUserDisplayInfo();
  }

  /**
   * Check if an element is a divider (for template)
   */
  IsMenuDivider(element: UserMenuElement): boolean {
    return isUserMenuDivider(element);
  }

  /** @deprecated Use {@link IsMenuDivider}. */
  isMenuDivider(element: UserMenuElement): boolean {
    return this.IsMenuDivider(element);
  }

  /**
   * Cast element to UserMenuItem (for template type safety)
   * Call this only after checking !isMenuDivider(element)
   */
  AsMenuItem(element: UserMenuElement): UserMenuItem {
    return element as UserMenuItem;
  }

  /** @deprecated Use {@link AsMenuItem}. */
  asMenuItem(element: UserMenuElement): UserMenuItem {
    return this.AsMenuItem(element);
  }


  /**
   * Pin the currently active resource to the Home dashboard
   */
  private async handlePinToHome(): Promise<void> {
    const activeTabId = this.workspaceManager.GetActiveTabId();
    if (!activeTabId) {
      console.warn('Pin to Home: No active tab found');
      return;
    }

    const activeTab = this.workspaceManager.GetTab(activeTabId);
    if (!activeTab) {
      console.warn('Pin to Home: Active tab not found');
      return;
    }

    // Ensure pins are loaded before adding
    await this.homePinService.LoadPins();

    const resourceType = this.resolveTabResourceType(activeTab);

    // Resolve a better display name for record pins
    let displayName = activeTab.title;
    if (resourceType === 'Records') {
      const resolved = await this.resolveRecordDisplayName(activeTab);
      if (resolved) displayName = resolved;
    }

    // Resolve nav item icon for Custom pins
    let pinIcon: string | undefined;
    if (resourceType === 'Custom' && this.ActiveApp) {
      const navItemName = activeTab.configuration?.['navItemName'] as string;
      if (navItemName) {
        const navItems = await this.ActiveApp.GetNavItems();
        const navItem = navItems.find(ni => ni.Label === navItemName);
        pinIcon = navItem?.Icon || undefined;
      }
    }

    const added = this.homePinService.AddPin({
      DisplayName: displayName,
      ResourceType: resourceType,
      ApplicationID: activeTab.applicationId,
      ApplicationName: this.ActiveApp?.Name,
      Icon: pinIcon,
      Color: this.ActiveApp?.GetColor() || undefined,
      Configuration: activeTab.configuration as Record<string, unknown>
    });

    if (added) {
      // Capture the preview in the BACKGROUND — do not block pin completion (and the
      // "Pinning..." overlay) on it. The thumbnail is purely decorative, and capture can
      // be expensive for heavy resources (e.g. the Data Explorer's large grid/map DOM,
      // where html-to-image clones the whole tree synchronously). The pin already exists
      // the moment AddPin() returns, so let the overlay clear immediately.
      void this.captureAndAttachThumbnail(activeTab, resourceType);
    } else {
      MJNotificationService.Instance.CreateSimpleNotification(
        `"${activeTab.title}" is already pinned to Home`, 'info', 3000
      );
    }
  }

  /**
   * Capture a thumbnail of the currently visible content and attach it to the pin.
   */
  private async captureAndAttachThumbnail(tab: WorkspaceTab, resourceType: string): Promise<void> {
    try {
      if (!this.TabContainerRef) return;
      const thumbnail = await this.TabContainerRef.CaptureActiveThumbnail();
      if (thumbnail) {
        const pin = this.homePinService.FindPin(resourceType, tab.configuration as Record<string, unknown>);
        if (pin) {
          this.homePinService.UpdatePin(pin.Id, { Thumbnail: thumbnail });
        }
      }
    } catch {
      // Thumbnail capture is best-effort
    }
  }

  /**
   * Resolve a friendly display name for a record tab using GetEntityRecordNames.
   */
  private async resolveRecordDisplayName(tab: WorkspaceTab): Promise<string | null> {
    try {
      const config = tab.configuration;
      const entityName = (config['Entity'] || config['entity']) as string;
      const recordId = config['recordId'] as string;
      if (!entityName || !recordId) return null;

      const md = this.ProviderToUse;
      const entityInfo = md.Entities.find(e => e.Name === entityName);
      if (!entityInfo) return null;

      // recordId is the tab's compact key segment (bare value, or "F1|v1||F2|v2" for a composite key)
      const compositeKey = CompositeKey.FromURLSegment(entityInfo, recordId);
      if (compositeKey.KeyValuePairs.length === 0) return null;

      const results = await md.GetEntityRecordNames([{ EntityName: entityName, CompositeKey: compositeKey }]);
      const rawName = results.length > 0 && results[0].Success ? results[0].RecordName : null;
      return FormatEntityRecordDisplayTitle(entityInfo, entityName, compositeKey, rawName);
    } catch {
      // Fall through to null
    }
    return null;
  }

  private showPinProgress(text: string): void {
    this.PinProgressText = text;
    this.PinProgressVisible = true;
    this.cdr.detectChanges();
  }

  private hidePinProgress(): void {
    this.PinProgressVisible = false;
    this.PinProgressText = '';
    this.cdr.detectChanges();
  }

  /**
   * Resolve a WorkspaceTab's resource type to a human-readable string
   * used by the pin service for matching and by the Home dashboard for navigation.
   */
  private resolveTabResourceType(tab: WorkspaceTab): string {
    const config = tab.configuration;
    const rt = (config.resourceType as string) || '';
    if (rt === 'Dashboards' || config['dashboardId']) return 'Dashboards';
    if (rt === 'User Views' || rt === 'MJ: User Views' || config['viewId']) return 'User Views';
    if (rt === 'Queries' || config['queryId']) return 'Queries';
    if (rt === 'Records' || (config['Entity'] && config['recordId'])) return 'Records';
    if (rt === 'Custom' || config['navItemName']) return 'Custom';
    return rt || 'Custom';
  }

  /**
   * Log current workspace configuration to console (debug)
   */
  OnLogLayout(): void {
    const config = this.workspaceManager.GetConfiguration();
    console.log('📋 Workspace Configuration:', JSON.stringify(config, null, 2));
    console.log('📋 Workspace Configuration (object):', config);
    this.UserMenuVisible = false;
  }

  /** @deprecated Use {@link OnLogLayout}. */
  onLogLayout(): void {
    return this.OnLogLayout();
  }

  /**
   * Reset workspace layout - clears all tabs and switches to single-resource mode
   */
  async OnResetLayout(): Promise<void> {
    this.UserMenuVisible = false;

    // Get current active app to create a fresh default tab
    const currentApp = this.ActiveApp;
    if (!currentApp) {
      console.warn('No active app to reset to');
      return;
    }

    // Create a fresh configuration with just one default tab
    const defaultTabRequest = await currentApp.CreateDefaultTab();
    if (!defaultTabRequest) {
      console.warn('Could not create default tab for app');
      return;
    }

    // Generate a new tab ID
    const newTabId = uuidv4();

    // Create minimal configuration with single tab (will trigger single-resource mode)
    const freshConfig = {
      version: 1,
      layout: {
        root: {
          type: 'row' as const,
          content: []
        }
      },
      activeTabId: newTabId,
      theme: 'light' as const,
      preferences: {
        tabPosition: 'top' as const,
        showTabIcons: true,
        autoSaveInterval: 5000
      },
      tabs: [{
        id: newTabId,
        applicationId: defaultTabRequest.ApplicationId,
        title: defaultTabRequest.Title,
        resourceTypeId: defaultTabRequest.ResourceTypeId || '',
        resourceRecordId: defaultTabRequest.ResourceRecordId || '',
        isPinned: false,
        sequence: 0,
        lastAccessedAt: new Date().toISOString(),
        configuration: defaultTabRequest.Configuration || {}
      }]
    };

    // Update workspace configuration
    this.workspaceManager.UpdateConfiguration(freshConfig);
  }

  /** @deprecated Use {@link OnResetLayout}. */
  async onResetLayout(): Promise<void> {
    return this.OnResetLayout();
  }

  /**
   * Logout user and clear authentication data
   */
  async OnLogout(): Promise<void> {
    this.UserMenuVisible = false;
    // Wait (bounded to 3s) for Web Push unsubscribe & presence disconnect BEFORE tearing down auth tokens
    // so a shared browser does not continue receiving the previous user's notifications.
    const LOGOUT_CLEANUP_TIMEOUT_MS = 3000; // Bounded grace timeout so logout never hangs on slow networks
    await Promise.race([
      Promise.allSettled([
        this.osNotificationService?.UnsubscribeWebPush({ Provider: this.ProviderToUse }) ?? Promise.resolve(true),
        this.reportNotificationPresence(false, true),
      ]),
      new Promise<void>((resolve) => setTimeout(resolve, LOGOUT_CLEANUP_TIMEOUT_MS)),
    ]);
    // Global sign-out: the only place a Meet session is cleared without its owner's token.
    this.meetActiveSession?.ForceClearSession();
    this.publishDesktopCompanionUser(null);
    this.authBase.logout();
    localStorage.removeItem('auth');
    localStorage.removeItem('claims');
  }

  private readonly notificationPresenceSessionId = `mj-client-${ShellComponent.generatePresenceSessionToken()}`;
  private presenceCleanupFns: Array<() => void> = [];
  private presenceHeartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private static generatePresenceSessionToken(): string {
    const cryptoObj = globalThis.crypto;
    if (typeof cryptoObj?.randomUUID === 'function') {
      return cryptoObj.randomUUID();
    }
    if (typeof cryptoObj?.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      cryptoObj.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now().toString(36)}`;
  }

  /**
   * Fetches client-safe Web Push / privacy floor config (`GetNotificationClientConfig`), syncs any
   * existing Web Push subscription, and attaches focus/visibility presence heartbeats (Decision A5).
   */
  private async bootstrapNotificationClientConfigAndPresence(): Promise<void> {
    const provider = this.ProviderToUse;
    if (provider instanceof GraphQLDataProvider) {
      try {
        const res = await provider.ExecuteGQL(
          `query GetNotificationClientConfig {
            GetNotificationClientConfig {
              WebPushEnabled
              VapidPublicKey
              MinPrivacyMode
            }
          }`,
          {}
        ) as { GetNotificationClientConfig?: { WebPushEnabled: boolean; VapidPublicKey: string | null; MinPrivacyMode?: 'Full' | 'TitleOnly' | 'Generic' } };
        const cfg = res?.GetNotificationClientConfig;
        if (cfg && this.osNotificationService) {
          this.osNotificationService.ConfigureWebPush(cfg);
          await this.osNotificationService.SyncExistingWebPushSubscription({ Provider: provider });
        }
      } catch {
        // Non-fatal: older servers or unconfigured deployments may not expose Web Push config.
      }
    }
    this.attachNotificationPresenceHeartbeats();
  }

  private attachNotificationPresenceHeartbeats(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined' || this.presenceCleanupFns.length > 0) {
      return;
    }
    const PRESENCE_HEARTBEAT_INTERVAL_MS = 30_000; // 30s focus heartbeat within Decision A5 60s active window
    const sendState = (): void => {
      const focused = !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
      void this.reportNotificationPresence(focused, false);
    };
    const onFocus = (): void => void this.reportNotificationPresence(true, false);
    const onBlur = (): void => void this.reportNotificationPresence(false, false);
    const onUnload = (): void => void this.reportNotificationPresence(false, true);

    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', sendState);
    window.addEventListener('beforeunload', onUnload);

    this.presenceCleanupFns.push(
      () => window.removeEventListener('focus', onFocus),
      () => window.removeEventListener('blur', onBlur),
      () => document.removeEventListener('visibilitychange', sendState),
      () => window.removeEventListener('beforeunload', onUnload),
    );
    sendState();
    this.presenceHeartbeatTimer = setInterval(sendState, PRESENCE_HEARTBEAT_INTERVAL_MS);
  }

  private async reportNotificationPresence(focused: boolean, disconnected: boolean): Promise<void> {
    const provider = this.ProviderToUse;
    if (!(provider instanceof GraphQLDataProvider)) {
      return;
    }
    const clientKind = this.osNotificationService?.HostKind === 'electron' ? 'desktop' : 'browser';
    try {
      await provider.ExecuteGQL(
        `mutation ReportNotificationClientPresence($SessionID: String!, $ClientKind: String!, $Focused: Boolean!, $Disconnected: Boolean) {
          ReportNotificationClientPresence(SessionID: $SessionID, ClientKind: $ClientKind, Focused: $Focused, Disconnected: $Disconnected) {
            Success
          }
        }`,
        {
          SessionID: this.notificationPresenceSessionId,
          ClientKind: clientKind,
          Focused: focused,
          Disconnected: disconnected,
        }
      );
    } catch {
      // Presence heartbeat is best-effort; never interrupt UI interactions.
    }
  }

  /** @deprecated Use {@link OnLogout}. */
  async onLogout(): Promise<void> {
    return this.OnLogout();
  }

  /**
   * Load user avatar from database, auto-sync from auth provider if needed
   */
  private async loadUserAvatar(currentUserInfo: { ID: string; FirstLast?: string; Name?: string; Email?: string }): Promise<void> {
    try {
      const md = this.ProviderToUse;
      this.userName = currentUserInfo.FirstLast || currentUserInfo.Name || 'User';
      this.UserEmail = currentUserInfo.Email || '';

      // Load the full MJUserEntity to access avatar fields
      const currentUserEntity = await md.GetEntityObject<MJUserEntity>('MJ: Users');
      await currentUserEntity.Load(currentUserInfo.ID);

      // Store reference for user menu
      this.userEntity = currentUserEntity;

      // Auto-sync avatar from auth provider if user has no avatar settings in DB
      if (!currentUserEntity.UserImageURL && !currentUserEntity.UserImageIconClass) {
        const synced = await this.syncAvatarFromAuthProvider(currentUserEntity);
        if (synced) {
          // Reload user entity to get saved values
          await currentUserEntity.Load(currentUserInfo.ID);
        }
      }

      // Load avatar for display (always from DB after potential sync)
      this.applyUserAvatar(currentUserEntity);
      this.publishDesktopCompanionUser(currentUserEntity.Name || this.userName);
    } catch (error) {
      console.warn('Could not load user avatar:', error);
      // Use fallback
      this.UserImageURL = '';
      this.UserIconClass = null;
      this.publishDesktopCompanionUser(this.userName || null);
    }
  }

  /** Wires Electron handshake, titlebar overlay sync, updater pill, deep links, menu actions, and companion sync. */
  private initializeDesktopHostIntegration(): void {
    if (!this.IsDesktopHost || !this.desktopShell) {
      return;
    }
    void this.desktopShell.Handshake({
      ExplorerVersion: this.MJVersion,
      UserAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    });
    this.subscribeDesktopUpdates();
    this.subscribeDesktopTitleBarOverlayTheme();
    this.subscribeDesktopNavigationAndMenus();
    if (!this.IsTearOffWindow) {
      this.startDesktopCompanionSync();
    }
  }

  /** Subscribes to Electron auto-updater snapshots and hydrates initial ready-to-apply state on load. */
  private subscribeDesktopUpdates(): void {
    if (!this.desktopShell) {
      return;
    }
    let receivedLiveSnapshot = false;
    this.subscriptions.push(
      this.desktopShell.UpdateSnapshot$.pipe(takeUntil(this.destroy$)).subscribe((snapshot) => {
        receivedLiveSnapshot = true;
        this.applyDesktopUpdateSnapshot(snapshot);
      })
    );
    void this.hydrateInitialDesktopUpdateSnapshot(() => receivedLiveSnapshot);
  }

  /** Fetches the initial desktop update snapshot so pre-downloaded updates immediately show the restart pill. */
  private async hydrateInitialDesktopUpdateSnapshot(hasReceivedLiveSnapshot: () => boolean): Promise<void> {
    if (!this.desktopShell || typeof this.desktopShell.GetUpdateSnapshot !== 'function') {
      return;
    }
    try {
      const snapshot = await this.desktopShell.GetUpdateSnapshot();
      if (!hasReceivedLiveSnapshot() && !this.destroy$.closed && snapshot) {
        this.applyDesktopUpdateSnapshot(snapshot);
      }
    } catch (error) {
      console.warn('Could not fetch initial desktop update snapshot:', error);
    }
  }

  /** Applies an auto-updater snapshot to the shell's update pill state and triggers change detection. */
  private applyDesktopUpdateSnapshot(snapshot: DesktopBridgeUpdateSnapshot | null | undefined): void {
    this.DesktopUpdateReadyVersion = ResolveDesktopUpdateReadyVersion(snapshot);
    if (!this.DesktopUpdateReadyVersion) {
      this.DesktopUpdateApplying = false;
    }
    this.cdr.markForCheck();
  }

  /** Mirrors light/dark theme surface tokens to Windows/Linux native `titleBarOverlay` controls. */
  private subscribeDesktopTitleBarOverlayTheme(): void {
    const platform = this.DesktopPlatform;
    if (platform !== 'win32' && platform !== 'linux') {
      return;
    }
    this.subscriptions.push(
      this.themeService.AppliedTheme$.pipe(takeUntil(this.destroy$)).subscribe(() => {
        this.syncDesktopTitleBarOverlay();
      })
    );
  }

  /** Reads computed `--mj-bg-surface` / `--mj-text-primary` tokens and pushes them to Electron's titleBarOverlay. */
  private syncDesktopTitleBarOverlay(): void {
    if (!this.IsDesktopHost || !this.desktopShell) {
      return;
    }
    const platform = this.DesktopPlatform;
    if (platform !== 'win32' && platform !== 'linux') {
      return;
    }
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
      return;
    }
    const heightPx = this.IsTearOffWindow
      ? DESKTOP_TEAROFF_TITLEBAR_OVERLAY_HEIGHT_PX
      : DESKTOP_TITLEBAR_OVERLAY_HEIGHT_PX;
    const overlayTheme = ResolveDesktopTitleBarOverlayTheme(getComputedStyle(document.documentElement), heightPx);
    if (overlayTheme) {
      void this.desktopShell.SetTitleBarOverlayTheme(overlayTheme);
    }
  }

  /** Subscribes to Electron `mj://` deep links, main-process navigate intents, and native OS menu actions. */
  private subscribeDesktopNavigationAndMenus(): void {
    if (!this.desktopShell) {
      return;
    }
    this.subscriptions.push(
      this.desktopShell.DeepLinkIntent$.pipe(takeUntil(this.destroy$)).subscribe((intent) => {
        void this.handleDesktopDeepLink(intent);
      }),
      this.desktopShell.MainNavigate$.pipe(takeUntil(this.destroy$)).subscribe((event) => {
        void this.handleDesktopMainNavigate(event);
      }),
      this.desktopShell.MenuAction$.pipe(takeUntil(this.destroy$)).subscribe((action) => {
        void this.handleDesktopMenuAction(action);
      })
    );
  }

  /** Starts reactive mirroring of theme, user, brand/server metadata, notifications, and active Meet calls to desktop companions. */
  private startDesktopCompanionSync(): void {
    if (!this.desktopCompanionSync) {
      return;
    }
    const currentDisplayName = this.desktopCompanionUser$?.value?.DisplayName ?? (this.userName || null);
    this.publishDesktopCompanionUser(currentDisplayName);
    this.desktopCompanionSync.StartAutoSync({
      IsDarkTheme$: this.themeService.AppliedTheme$.pipe(
        map((themeId) => this.themeService.GetThemeDefinition(themeId)?.BaseTheme === 'dark')
      ),
      User$: this.desktopCompanionUser$.asObservable(),
      RecentNotifications$: MJNotificationService.Notifications$.pipe(
        map((notifications) => MapUserNotificationsToCompanionItems(notifications))
      ),
      UnreadNotifications$: MJNotificationService.UnreadCount$,
      CallState$: this.meetActiveSession
        ? this.meetActiveSession.State$.pipe(map(MapMeetSessionToMiniBarPatch))
        : undefined,
    });
    this.subscribeDesktopCompanionNotificationActions();
  }

  /** Handles Tray Popover quick actions (e.g., inline Mark Read) pushed from Electron main. */
  private subscribeDesktopCompanionNotificationActions(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const bridge = Reflect.get(window, 'mjDesktopBridge');
    const companion = bridge && typeof bridge === 'object' ? Reflect.get(bridge, 'Companion') : null;
    const onAction =
      companion && typeof companion === 'object' ? Reflect.get(companion, 'OnNotificationAction') : null;
    if (typeof onAction !== 'function') {
      return;
    }
    const unsubscribe = onAction((payload: Record<string, string | number | boolean | null>) => {
      if (payload?.['Action'] === 'mark-read' && typeof payload['NotificationId'] === 'string') {
        void this.markCompanionNotificationRead(payload['NotificationId']);
      }
    });
    if (typeof unsubscribe === 'function') {
      this.presenceCleanupFns.push(unsubscribe);
    }
  }

  private async markCompanionNotificationRead(notificationId: string): Promise<void> {
    const trimmed = notificationId.trim();
    if (!trimmed) {
      return;
    }
    let target: MJUserNotificationEntity | undefined;
    try {
      target = UserInfoEngine.Instance.UserNotificationsIfPermitted.find((n) => UUIDsEqual(n.ID, trimmed));
    } catch {
      return;
    }
    if (!target || !target.Unread) {
      return;
    }
    target.Unread = false;
    MJNotificationService.UpdateNotificationObservables();
    void this.osNotificationService?.Dismiss(`mj-notif:${NormalizeUUID(trimmed)}`);
    try {
      const saved = await target.Save();
      if (!saved) {
        target.Unread = true;
        MJNotificationService.UpdateNotificationObservables();
      }
    } catch {
      target.Unread = true;
      MJNotificationService.UpdateNotificationObservables();
    }
  }

  /** Emits the signed-in user's display name plus active brand/server metadata to the desktop companion sync stream. */
  private publishDesktopCompanionUser(displayName: string | null): void {
    const trimmed = typeof displayName === 'string' ? displayName.trim() : '';
    const brandName = this.resolveDesktopCompanionBrandName();
    const serverUrl = this.resolveDesktopCompanionServerUrl();
    this.desktopCompanionUser$?.next({
      DisplayName: trimmed.length > 0 ? trimmed : null,
      ...(brandName ? { BrandName: brandName } : {}),
      ...(serverUrl ? { ServerUrl: serverUrl } : {}),
    });
  }

  private resolveDesktopCompanionBrandName(): string | null {
    return ResolveDesktopCompanionBrandName(
      this.titleService,
      typeof document !== 'undefined' ? document.title : null
    );
  }

  private resolveDesktopCompanionServerUrl(): string | null {
    let provider: IMetadataProvider | null = null;
    try {
      provider = this.getProviderSafe();
    } catch {
      provider = null;
    }
    return ResolveDesktopCompanionServerUrl(provider ?? Metadata.Provider);
  }

  private handleDesktopDeepLink(intent: ParsedExplorerDesktopDeepLink): Promise<boolean> {
    if (this.shouldSkipDuplicateDesktopNavigation(BuildDesktopDeepLinkDedupKey(intent), 'deep-link')) {
      return Promise.resolve(false);
    }
    return DispatchDesktopDeepLinkIntent(intent, this.buildDesktopNavigationTargets());
  }

  private handleDesktopMainNavigate(event: DesktopShellNavigateEvent): Promise<boolean> {
    if (this.shouldSkipDuplicateDesktopNavigation(BuildDesktopMainNavigateDedupKey(event), 'main-navigate')) {
      return Promise.resolve(false);
    }
    if (event.NotificationId) {
      void this.markCompanionNotificationRead(event.NotificationId);
    }
    return DispatchDesktopMainNavigateEvent(event, this.buildDesktopNavigationTargets());
  }

  private shouldSkipDuplicateDesktopNavigation(
    dedupKey: string | null,
    channel: 'deep-link' | 'main-navigate'
  ): boolean {
    if (!dedupKey) {
      return false;
    }
    const now = Date.now();
    const prev = this.lastDesktopNavDispatch;
    if (
      prev &&
      prev.Key === dedupKey &&
      prev.Channel !== channel &&
      now - prev.TimestampMs <= DESKTOP_NAV_DEDUP_WINDOW_MS
    ) {
      return true;
    }
    this.lastDesktopNavDispatch = { Key: dedupKey, Channel: channel, TimestampMs: now };
    return false;
  }

  private handleDesktopMenuAction(action: DesktopShellMenuAction): Promise<boolean> {
    return DispatchDesktopMenuAction(action, {
      CloseActiveTab: () => this.closeActiveTabForDesktop(),
      ReopenLastClosedTab: () => this.reopenLastClosedTabForDesktop(),
      OpenOmnibar: () => this.OpenOmnibar(),
      NavigateBack: () => {
        if (typeof window !== 'undefined' && window.history) {
          window.history.back();
        }
      },
      NavigateForward: () => {
        if (typeof window !== 'undefined' && window.history) {
          window.history.forward();
        }
      },
      TearOffActiveTab: () => this.tearOffActiveTabForDesktop(),
      SwitchWorkspace: () => this.desktopShell?.SwitchWorkspace() ?? Promise.resolve(false),
      ManageWorkspaces: () => this.desktopShell?.ManageWorkspaces() ?? Promise.resolve(false),
      CheckForUpdates: () => this.desktopShell?.CheckForUpdates() ?? Promise.resolve(null),
    });
  }

  private buildDesktopNavigationTargets(): DesktopNavigationDispatchTargets {
    return {
      OpenChat: (options) => this.openChatForDesktop(options),
      OpenDashboard: (dashboardId) => {
        this.navigationService.OpenDashboard(dashboardId, 'Dashboard');
      },
      TearOffDashboard: (dashboardId) => this.desktopShell?.TearOffDashboard(dashboardId) ?? Promise.resolve(false),
      OpenEntityRecord: (entityName, recordId) => this.openEntityRecordForDesktop(entityName, recordId),
      SwitchAppBySlug: (appSlug) => this.switchAppBySlugForDesktop(appSlug),
      NavigateByUrl: (relativePath) => this.router.navigateByUrl(relativePath),
      OpenApprovalRequest: (requestId) => this.openApprovalRequestForDesktop(requestId),
      OpenNotificationTarget: (notificationId) => this.openNotificationTargetForDesktop(notificationId),
    };
  }

  private async openApprovalRequestForDesktop(requestId: string): Promise<boolean> {
    if (!this.sharedService || !this.navigationService || !this.appManager) {
      return false;
    }
    return NavigateToAgentRequestById(requestId, {
      SharedService: this.sharedService,
      NavigationService: this.navigationService,
      AppManager: this.appManager,
      Provider: this.getProviderSafe() ?? undefined,
    });
  }

  private async openNotificationTargetForDesktop(notificationId: string): Promise<boolean> {
    const trimmed = notificationId.trim();
    if (!trimmed) {
      return false;
    }
    let entity: MJUserNotificationEntity | null = null;
    try {
      entity = UserInfoEngine.Instance.UserNotifications.find((n) => UUIDsEqual(n.ID, trimmed)) ?? null;
    } catch {
      return false;
    }
    if (!entity || !this.sharedService || !this.navigationService || !this.appManager) {
      return false;
    }
    return NavigateToNotificationTarget(entity, {
      SharedService: this.sharedService,
      NavigationService: this.navigationService,
      AppManager: this.appManager,
      Provider: this.getProviderSafe() ?? undefined,
    });
  }

  private async openChatForDesktop(options: DesktopChatNavigationOptions): Promise<boolean> {
    const chatApp = this.appManager.GetAppByName('Chat') ?? this.appManager.GetAppByPath('chat');
    if (!chatApp) {
      return false;
    }
    const navConfig: Record<string, string> = {};
    if (options.ConversationId) {
      navConfig['conversationId'] = options.ConversationId;
    }
    if (options.MessageId) {
      navConfig['messageId'] = options.MessageId;
    }
    if (options.PromptText) {
      navConfig['prompt'] = options.PromptText;
    }
    if (options.AgentId) {
      navConfig['agentId'] = options.AgentId;
    }
    if (options.AgentName) {
      navConfig['agentName'] = options.AgentName;
    }
    if (options.VoiceSessionActive) {
      navConfig['voice'] = 'true';
    }
    await this.navigationService.OpenNavItemByName(
      'Conversations',
      navConfig,
      chatApp.ID,
      Object.keys(navConfig).length > 0 ? { queryParams: { ...navConfig } } : undefined
    );
    return true;
  }

  private openEntityRecordForDesktop(entityName: string, recordId: string): boolean {
    const provider = this.getProviderSafe();
    const entityInfo = provider?.EntityByName(entityName);
    let compositeKey: CompositeKey;
    try {
      if (entityInfo) {
        compositeKey = CompositeKey.FromURLSegment(entityInfo, recordId);
      } else {
        compositeKey = new CompositeKey();
        compositeKey.SimpleLoadFromURLSegment(recordId);
      }
    } catch (error) {
      console.warn(
        `Ignoring malformed desktop record deep link for entity "${entityName}" and recordId "${recordId}":`,
        error
      );
      return false;
    }
    this.navigationService.OpenEntityRecord(entityInfo?.Name ?? entityName, compositeKey, {
      Provider: provider,
    });
    return true;
  }

  private async switchAppBySlugForDesktop(appSlug: string): Promise<boolean> {
    const trimmed = appSlug.trim();
    if (!trimmed) {
      return false;
    }
    const lower = trimmed.toLowerCase();
    const matchedApp =
      this.appManager.GetAppByPath(trimmed) ??
      this.appManager.GetAppByName(trimmed) ??
      this.appManager.GetAllApps().find(
        (app) =>
          app.Path?.toLowerCase() === lower ||
          app.Name.toLowerCase() === lower ||
          UUIDsEqual(app.ID, trimmed)
      );
    if (!matchedApp) {
      return false;
    }
    await this.OnAppSwitch(matchedApp.ID);
    return true;
  }

  private closeActiveTabForDesktop(): boolean {
    const activeTabId = this.workspaceManager?.GetActiveTabId?.();
    if (!activeTabId) {
      return false;
    }
    const activeTab = this.workspaceManager.GetTab(activeTabId);
    if (activeTab) {
      this.recentlyClosedDesktopTabs.push({
        ...activeTab,
        configuration: activeTab.configuration ? { ...activeTab.configuration } : {},
      });
    }
    this.workspaceManager.CloseTab(activeTabId);
    return true;
  }

  private reopenLastClosedTabForDesktop(): boolean {
    const lastClosed = this.recentlyClosedDesktopTabs.pop();
    if (!lastClosed) {
      return false;
    }
    const appColor = this.appManager.GetAppById(lastClosed.applicationId)?.GetColor() ?? this.ActiveApp?.GetColor() ?? '';
    this.workspaceManager.OpenTab(
      {
        ApplicationId: lastClosed.applicationId,
        Title: lastClosed.title,
        ResourceTypeId: lastClosed.resourceTypeId,
        ResourceRecordId: lastClosed.resourceRecordId,
        Configuration: lastClosed.configuration,
        IsPinned: true,
      },
      appColor
    );
    return true;
  }

  private async tearOffActiveTabForDesktop(): Promise<boolean> {
    if (!this.desktopShell) {
      return false;
    }
    const activeTabId = this.workspaceManager?.GetActiveTabId?.();
    const activeTab = activeTabId ? this.workspaceManager.GetTab(activeTabId) : undefined;
    const relativePath = ResolveDesktopCurrentTabRelativePath(
      this.router?.url,
      typeof window !== 'undefined' ? window.location?.pathname : undefined,
      typeof window !== 'undefined' ? window.location?.search : undefined
    );
    if (!relativePath) {
      return false;
    }
    return this.desktopShell.TearOffUrl(relativePath, activeTab?.title);
  }

  /**
   * Syncs avatar from auth provider (Microsoft, Google, etc.)
   */
  private async syncAvatarFromAuthProvider(user: any): Promise<boolean> {
    try {
      // v3.0 API - Clean encapsulation! No provider-specific logic needed!
      // The provider handles whether it's Graph API, Auth0, or Okta internally
      const pictureUrl = await this.authBase.getProfilePictureUrl();

      if (pictureUrl) {
        return await this.userAvatarService.syncFromImageUrl(user, pictureUrl);
      }

      return false;
    } catch (error) {
      console.warn('Could not sync avatar from auth provider:', error);
      return false;
    }
  }

  /**
   * Apply user avatar to component state
   * Priority: UserImageURL > UserImageIconClass > default icon
   */
  private applyUserAvatar(user: any): void {
    if (user.UserImageURL) {
      this.UserImageURL = user.UserImageURL;
      this.UserIconClass = null;
    } else if (user.UserImageIconClass) {
      this.UserIconClass = user.UserImageIconClass;
      this.UserImageURL = '';
    } else {
      // Default fallback - show icon
      this.UserImageURL = '';
      this.UserIconClass = null;
    }
    this.cdr.detectChanges();
  }

  /**
   * Update browser tab title based on current app and active tab.
   * Format: "Resource Name - App Name - MemberJunction"
   */
  private updateBrowserTitle(config: WorkspaceConfiguration): void {
    // Find the active tab
    const activeTab = config.tabs?.find(tab => tab.id === config.activeTabId);

    // Get app name
    const appName = this.ActiveApp?.Name || null;

    // Get resource name from active tab
    let resourceName: string | null = null;
    if (activeTab) {
      resourceName = ResolveRecordTabDisplayTitle(activeTab, this.ProviderToUse);
    }

    // Update title via TitleService
    this.titleService.setContext(appName, resourceName);
  }

  // ========================================
  // SEARCH FUNCTIONALITY
  // ========================================

  /**
   * Load searchable entities from metadata
   */
  private async loadSearchableEntities(): Promise<void> {
    const md = this.ProviderToUse;
    this.SearchableEntities = md.Entities.filter((e) => e.AllowUserSearchAPI).sort((a, b) => a.Name.localeCompare(b.Name));
    if (this.SearchableEntities.length > 0) {
      this.SelectedEntity = this.SearchableEntities[0];
    }
  }

  /**
   * Toggle search popup visibility
   */
  ToggleSearch(): void {
    if (!this.ShowSearchBar) {
      return;
    }
    if (this.UseOmnibar) {
      this.OpenOmnibar();
      return;
    }
    this.IsSearchOpen = !this.IsSearchOpen;

    // Focus on search input when opened
    if (this.IsSearchOpen) {
      setTimeout(() => {
        if (this.SearchInput && this.SearchInput.nativeElement) {
          this.SearchInput.nativeElement.focus();
        }
      }, 100);
    }
  }

  /** @deprecated Use {@link ToggleSearch}. */
  toggleSearch(): void {
    return this.ToggleSearch();
  }

  /**
   * Close search popup
   */
  CloseSearch(): void {
    this.IsSearchOpen = false;
  }

  /** @deprecated Use {@link CloseSearch}. */
  closeSearch(): void {
    return this.CloseSearch();
  }

  /**
   * Handle search submission
   */
  OnSearch(event: Event): void {
    if (!this.SearchInput) {
      return;
    }

    const inputValue = this.SearchInput.nativeElement.value;
    if (inputValue && inputValue.length > 0 && inputValue.trim().length > 2) {
      this.SearchInput.nativeElement.value = ''; // Clear input
      this.IsSearchOpen = false; // Close search popup

      // Navigate to search results
      if (this.SelectedEntity) {
        this.router.navigate(['resource', 'search', inputValue], { queryParams: { Entity: this.SelectedEntity.Name } });
      }
    } else {
      // Show warning notification
      MJGlobal.Instance.RaiseEvent({
        component: this,
        event: MJEventType.DisplaySimpleNotificationRequest,
        eventCode: "",
        args: {
          message: 'Please enter at least 3 characters to search',
          style: 'warning',
          DisplayDuration: 1500
        }
      });
    }
  }

  /** @deprecated Use {@link OnSearch}. */
  onSearch(event: Event): void {
    return this.OnSearch(event);
  }

  // ========================================
  // UNIVERSAL SEARCH EVENT HANDLERS
  // ========================================

  /**
   * The shell's ONLY `document:keydown` listener — handles every global chord.
   *
   * ⚠️ Do NOT add a second `@HostListener('document:keydown')` to this component.
   * Angular's compiler collects host listeners into an object keyed by event name,
   * so a second declaration for the same event SILENTLY REPLACES the first — no
   * build error, no warning, the earlier handler simply never registers. That is
   * exactly what happened here: a separate `handleGlobalKeyboardShortcuts` owned
   * Ctrl+/ and was overwritten by this method, so the command palette shortcut was
   * dead for its entire life. Every new global chord belongs in this one method.
   *
   * - **Ctrl/Cmd+K** summons search. Omnibar on: the modal palette opens from
   *   anywhere, even while typing (explicit chord, Slack/Linear semantics). Omnibar
   *   off: the chord FOCUSES the inline header composite on desktop (results attach
   *   beneath it), so keep the don't-steal-focus-mid-typing guard; on mobile (no
   *   composite rendered) it opens the Spotlight overlay instead.
   * - **Ctrl/Cmd+/** opens the command palette, even from an input — the chord can
   *   never be mistaken for ordinary typing. It yields only when an element under
   *   focus already handled it (`defaultPrevented`): CodeMirror binds Mod-/ to toggle
   *   comment and calls `preventDefault()` without stopping propagation.
   */
  @HostListener('document:keydown', ['$event'])
  OnGlobalKeydown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && this.ToursMenuOpen) {
          this.ToursMenuOpen = false;
          this.cdr.markForCheck();
          return;
      }

      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
      const isCtrlOrCmd = isMac ? event.metaKey : event.ctrlKey;
      if (!isCtrlOrCmd) {
          return;
      }

      if (event.key === '/') {
          if (event.defaultPrevented || this.shouldBlockCommandPaletteHotkey()) {
              return;
          }
          event.preventDefault();
          event.stopPropagation();
          if (this.UseOmnibar) {
              this.OpenOmnibar('/');
          } else {
              this.commandPaletteService.Open();
          }
          return;
      }

      if (event.key === 'k') {
          if (event.defaultPrevented || !this.ShowSearchBar) {
              return;
          }
          const target = event.target as HTMLElement;
          const inEditable = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;
          if (inEditable && !this.UseOmnibar) {
              return;
          }
          event.preventDefault();
          event.stopPropagation();
          this.OnHeaderSearchClick();
      }
  }

  private shouldBlockCommandPaletteHotkey(): boolean {
      if (!this._chromeFlags && !this.shellChromePolicyService) {
          return false;
      }
      return !this.ShowCommandPalette;
  }

  /** Header search affordance / Ctrl+K: route to whichever search surface applies.
      The mobile check matters: below the breakpoint the composite is CSS-hidden
      (.desktop-only) but its ViewChild still exists — focusing an invisible input
      would silently eat the interaction. */
  OnHeaderSearchClick(): void {
      // No search surface at all when the chrome hides search — the header affordance is
      // gone, but the Ctrl/Cmd+K chord and the mobile icon route here too.
      if (!this.ShowSearchBar) {
          return;
      }
      const isMobile = window.matchMedia('(max-width: 768px)').matches;
      if (this.UseOmnibar) {
          this.OpenOmnibar();
      } else if (!isMobile && this.ShellSearchComposite?.Focus) {
          // Omnibar-off desktop: the inline composite is on screen — focus it and
          // let its attached suggest dropdown do the work.
          this.ShellSearchComposite.Focus();
      } else {
          // Omnibar-off mobile: no visible inline composite — open the Spotlight overlay.
          this.LegacySearchOpen = true;
      }
  }

  OnSearchResultSelected(result: { EntityName: string; RecordID: string; ResultType?: string; RawMetadata?: string }): void {
      if (result.ResultType === 'storage-file') {
          if (!this.fileOpenService.OpenPreviewFromSearchResult(result.RawMetadata)) {
              this.fileOpenService.OpenFileFromSearchResult(result.RawMetadata);
          }
          return;
      }

      if (!result.EntityName || !result.RecordID) return;

      // Entity records — open via NavigationService. Search is a TRANSIENT
      // launcher: it dismisses on selection, so the page behind it is the
      // truthful origin (default capture) — "back" returns the user there.
      // Contrast the chat overlay, a persistent surface whose true origin is
      // the conversation (it passes an explicit recordSource).
      //
      // `RecordID` is a compact CompositeKey segment — the bare value for a single-column primary
      // key, "F1|v1||F2|v2" for a composite one — and the key column can have ANY name (the search
      // lanes read it off entity metadata). Resolve it against that metadata; hardcoding
      // `{ FieldName: 'ID' }` made Load() fail with "Primary key ID not found" for every entity
      // whose key isn't called ID, and could never open a composite-key record at all.
      const entityInfo = this.ProviderToUse.EntityByName(result.EntityName);
      const pkey = CompositeKey.FromURLSegment(entityInfo, result.RecordID);
      this.navigationService.OpenEntityRecord(result.EntityName, pkey, {
          Provider: this.ProviderToUse,
          ...(result.RawMetadata ? { SearchResultMetadata: result.RawMetadata } : {}),
      });
  }

  /** Legacy search overlay selection → same navigation path as the old composite. */
  OnOverlayResultSelected(event: { Result: { EntityName: string; RecordID: string; ResultType?: string; RawMetadata?: string } }): void {
      this.LegacySearchOpen = false;
      this.OnSearchResultSelected(event.Result);
  }

  /** Legacy search overlay "See all results" → the full Search Results workspace
      (same destination as the omnibar's see-all row). */
  OnOverlaySeeAll(query: string): void {
      this.LegacySearchOpen = false;
      this.navigationService.OpenSearch(query);
  }

  /** Command palette "Search everything" row → full Search Results workspace. Does
      nothing while the chrome hides search, like the other search entry points. */
  OnCommandPaletteSearch(query: string): void {
      if (!this.ShowSearchBar || !query.trim()) {
          return;
      }
      this.navigationService.OpenSearch(query);
  }

  /** Inline composite submit (Enter) → full Search Results workspace, carrying the
      composite's relevance/scope selections. */
  OnSearchSubmitted(query: string): void {
      if (query && query.trim().length >= 2) {
          const minRelevance = this.ShellSearchComposite?.MinRelevancePercent;
          const scopeIDs = this.ShellSearchComposite?.SelectedScopeIDs;
          const opts: { minRelevance?: number; scopeIDs?: string[] } = {};
          if (minRelevance) opts.minRelevance = minRelevance;
          if (scopeIDs && scopeIDs.length > 0) opts.scopeIDs = scopeIDs;
          this.navigationService.OpenSearch(query, Object.keys(opts).length > 0 ? opts : undefined);
      }
  }

  /** Inline composite's suggest-dropdown "See all N results" footer. */
  OnSeeAllSearch(query: string): void {
      this.OnSearchSubmitted(query);
  }

  // ========================================
  // NOTIFICATION FUNCTIONALITY
  // ========================================

  /**
   * Show notifications page as a tab
   */
  /** Toggle the global Activity drawer. */
  ToggleActivity(event: MouseEvent): void {
    event.stopPropagation();
    this.ActivityOpen = !this.ActivityOpen;
    if (this.ActivityOpen) {
      this.UserMenuVisible = false;
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link ToggleActivity}. */
  toggleActivity(event: MouseEvent): void {
    return this.ToggleActivity(event);
  }

  /**
   * Handle the header notification bell click (Decisions A1 & A5):
   * Auto-adopts the Unified Inbox app for the session if needed and jumps directly to
   * `/app/inbox?view=notifications` (no intermediate dropdown popover).
   */
  public OnNotificationsBellClick(event?: Event): void {
    event?.stopPropagation();
    if (this.navigationService?.CheckBeforeNavigate && !this.navigationService.CheckBeforeNavigate({
      Kind: 'user-menu',
      Label: 'notifications'
    })) {
      return;
    }
    this.ActivityOpen = false;
    this.UserMenuVisible = false;
    this.showNotifications();
  }

  /** Clear finished activities from the tracker. */
  ClearFinishedActivity(): void {
    this.activityService.ClearFinished();
  }

  /** @deprecated Use {@link ClearFinishedActivity}. */
  clearFinishedActivity(): void {
    return this.ClearFinishedActivity();
  }

  /** Close header drawers/popovers (Activity, Tours) when clicking anywhere outside them. */
  @HostListener('document:click', ['$event'])
  onDocumentClickCloseActivity(event?: Event): void {
    const target = event?.target as HTMLElement | null;
    let changed = false;
    if (this.ActivityOpen && !target?.closest?.('.activity-indicator')) {
      this.ActivityOpen = false;
      changed = true;
    }
    if (
      this.ToursMenuOpen &&
      !target?.closest?.('.user-menu') &&
      !target?.closest?.('.user-context-menu') &&
      !target?.closest?.('.tours-launcher-popover')
    ) {
      this.ToursMenuOpen = false;
      changed = true;
    }
    if (changed) {
      this.cdr.detectChanges();
    }
  }

  // ========================================
  // GUIDED TOURS & HELP LAUNCHER
  // ========================================

  public ToggleToursMenu(event: MouseEvent): void {
    event.stopPropagation();
    this.ActivityOpen = false;
    this.UserMenuVisible = false;
    this.ToursMenuOpen = !this.ToursMenuOpen;
    if (this.ToursMenuOpen) {
      this.ToursPopoverTab = 'screen';
      void this.RefreshToursLauncher();
    }
    this.cdr.markForCheck();
  }

  public OpenToursFromMenu(initialTab: 'screen' | 'all' | 'paths' = 'screen'): void {
    this.ActivityOpen = false;
    this.UserMenuVisible = false;
    this.ToursMenuOpen = true;
    this.ToursPopoverTab = initialTab;
    void this.RefreshToursLauncher();
    this.cdr.detectChanges();
  }

  public CloseToursMenu(): void {
    if (this.ToursMenuOpen) {
      this.ToursMenuOpen = false;
      this.cdr.markForCheck();
    }
  }

  public SetToursPopoverTab(tab: 'screen' | 'all' | 'paths'): void {
    this.ToursPopoverTab = tab;
    this.cdr.markForCheck();
  }

  public async RefreshToursLauncher(): Promise<void> {
    if (!this.tourHost) {
      return;
    }
    this.ToursLoading = true;
    this.TourVoiceGuideAvailable = this.tourHost.IsVoiceGuideAvailable;
    this.syncShellTourPrefsState(this.tourHost.GetPreferences());
    this.cdr.markForCheck();
    try {
      const prefsPromise = this.tourHost.EnsurePreferencesLoaded().then(() => {
        this.syncShellTourPrefsState(this.tourHost?.GetPreferences() ?? this.TourPrefs);
        this.cdr.markForCheck();
      });
      const [, suggested, allGroups, paths] = await Promise.all([
        prefsPromise,
        this.tourHost.GetEligibleTours(true),
        this.tourHost.GetAllToursByApplication(),
        this.tourHost.GetLearningPathSummaries(),
      ]);
      const statusByTourKey = new Map<string, { Completed: boolean; InProgress: boolean }>();
      for (const grp of allGroups) {
        for (const item of grp.Tours) {
          statusByTourKey.set(item.Tour.TourKey, {
            Completed: item.Completed,
            InProgress: item.InProgress,
          });
        }
      }
      this.SuggestedTours = suggested.slice(0, 8).map((entry) => {
        const st = statusByTourKey.get(entry.Tour.TourKey);
        return {
          ...entry,
          Completed: st?.Completed ?? false,
          InProgress: st?.InProgress ?? false,
        };
      });
      this.AllAppTourGroups = allGroups;
      this.LauncherLearningPaths = [...paths].sort((a, b) => {
        const aInProgress = a.PercentComplete > 0 && a.PercentComplete < 100;
        const bInProgress = b.PercentComplete > 0 && b.PercentComplete < 100;
        if (aInProgress !== bInProgress) return aInProgress ? -1 : 1;
        const aEssentials = a.Path.PathKey === 'core.essentials' || a.Path.Name === 'MJ Essentials';
        const bEssentials = b.Path.PathKey === 'core.essentials' || b.Path.Name === 'MJ Essentials';
        if (aEssentials !== bEssentials) return aEssentials ? -1 : 1;
        return a.Path.Name.localeCompare(b.Path.Name);
      });
      const nextExpanded = new Set<string>();
      for (const lp of this.LauncherLearningPaths) {
        if (lp.PercentComplete > 0 && lp.PercentComplete < 100) {
          nextExpanded.add((lp.Path.ID ?? lp.Path.PathKey).toLowerCase());
        }
      }
      this.ExpandedLearningPathIds = nextExpanded;
      if (this.SuggestedTours.length === 0 && this.AllAppTourGroups.length > 0 && this.ToursPopoverTab === 'screen') {
        this.ToursPopoverTab = 'all';
      }
    } catch {
      this.SuggestedTours = [];
      this.AllAppTourGroups = [];
      this.LauncherLearningPaths = [];
    } finally {
      this.ToursLoading = false;
      this.cdr.markForCheck();
    }
  }

  public StartLauncherTour(tourKey: string): void {
    this.ToursMenuOpen = false;
    this.cdr.markForCheck();
    void this.tourHost?.StartTour(tourKey, { LaunchSource: 'Launcher' });
  }

  public GetTourPathStepCount(tour: TourDefinition): number {
    return ComputeTypicalTourStepCount(tour);
  }

  public IsLearningPathExpanded(pathKeyOrId: string | undefined): boolean {
    if (!pathKeyOrId) {
      return false;
    }
    return this.ExpandedLearningPathIds.has(pathKeyOrId.toLowerCase());
  }

  public ToggleLearningPathExpanded(pathKeyOrId: string | undefined): void {
    if (!pathKeyOrId) {
      return;
    }
    const key = pathKeyOrId.toLowerCase();
    if (this.ExpandedLearningPathIds.has(key)) {
      this.ExpandedLearningPathIds.delete(key);
    } else {
      this.ExpandedLearningPathIds.add(key);
    }
    this.cdr.markForCheck();
  }

  public StopLauncherTour(): void {
    this.ToursMenuOpen = false;
    this.cdr.markForCheck();
    void this.tourHost?.StopActiveTour('User stopped from Tours & Help menu');
  }

  private getCurrentTourPrefsUserId(): string {
    return (this.ProviderToUse?.CurrentUser?.ID ?? '').trim().toLowerCase();
  }

  private syncShellTourPrefsState(prefs: TourPreferences): void {
    this.TourPrefs = prefs;
    this.TourPrefsLoaded = this.tourHost?.IsPreferencesLoaded() ?? false;
    this.tourPrefsUserId = this.getCurrentTourPrefsUserId();
  }

  private isTourPrefsActionStale(): boolean {
    if (!this.tourHost) {
      return false;
    }
    const activeUserId = this.getCurrentTourPrefsUserId();
    if (this.tourPrefsUserId !== activeUserId || !this.TourPrefsLoaded) {
      this.syncShellTourPrefsState(this.tourHost.GetPreferences());
      this.cdr.markForCheck();
      return true;
    }
    return false;
  }

  public ToggleTourOffersPref(): void {
    if (this.isTourPrefsActionStale()) {
      return;
    }
    const current = this.tourHost?.GetPreferences() ?? this.TourPrefs;
    this.TourPrefs = { ...current, OffersEnabled: !current.OffersEnabled };
    this.tourHost?.SavePreferences(this.TourPrefs);
    this.cdr.markForCheck();
  }

  public ToggleTourBeaconsPref(): void {
    if (this.isTourPrefsActionStale()) {
      return;
    }
    const current = this.tourHost?.GetPreferences() ?? this.TourPrefs;
    this.TourPrefs = { ...current, ShowBeacons: !current.ShowBeacons };
    this.tourHost?.SavePreferences(this.TourPrefs);
    this.cdr.markForCheck();
  }

  public SetPreferredGuideMode(mode: TourSessionGuideMode): void {
    if (this.isTourPrefsActionStale()) {
      return;
    }
    const current = this.tourHost?.GetPreferences() ?? this.TourPrefs;
    this.TourPrefs = { ...current, PreferredGuideMode: mode };
    this.tourHost?.SavePreferences(this.TourPrefs);
    this.cdr.markForCheck();
  }

  public ResetDismissedTours(): void {
    if (this.isTourPrefsActionStale()) {
      return;
    }
    this.tourHost?.ResetDismissedOffers();
    this.syncShellTourPrefsState(
      this.tourHost?.GetPreferences() ?? {
        ...this.TourPrefs,
        DismissedTourKeys: undefined,
      },
    );
    this.cdr.markForCheck();
  }

  public OpenToursOmnibar(): void {
    this.ToursMenuOpen = false;
    this.cdr.markForCheck();
    if (this.UseOmnibar) {
      this.OpenOmnibar('?');
    }
  }

  public OnTourVoiceGuideRequested(enabled: boolean): void {
    void this.tourHost?.RequestVoiceGuide(enabled);
  }

  public OnExpandTourVoiceOverlay(): void {
    this.tourHost?.ExpandVoiceOverlay();
  }

  public OnTourOfferAccepted(tourKey: string): void {
    void this.tourHost?.AcceptPendingOffer(tourKey);
  }

  public OnTourOfferDismissed(tourKey: string): void {
    if (
      !this.PendingTourOffer ||
      this.PendingTourOffer.TourKey.trim().toLowerCase() !== tourKey.trim().toLowerCase()
    ) {
      return;
    }
    this.tourHost?.DismissPendingOffer(tourKey);
  }

  /** Handle the Search action button in the mobile navigation drawer. */
  public OnMobileNavSearchClick(): void {
    if (this.navigationService?.CheckBeforeNavigate && !this.navigationService.CheckBeforeNavigate({
      Kind: 'mobile-nav',
      Label: 'search'
    })) {
      return;
    }
    this.ToggleSearch();
    this.CloseMobileNav();
  }

  /** Handle the Notifications action button in the mobile navigation drawer. */
  public OnMobileNavNotificationsClick(): void {
    if (this.navigationService?.CheckBeforeNavigate && !this.navigationService.CheckBeforeNavigate({
      Kind: 'mobile-nav',
      Label: 'notifications'
    })) {
      return;
    }
    this.showNotifications();
    this.CloseMobileNav();
  }

  showNotifications(): void {  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    MJGlobal.Instance.RaiseEvent({
      event: MJEventType.ComponentEvent,
      component: this,
      eventCode: EventCodes.ViewNotifications,
      args: {}
    });

    const inboxAppId =
      this.appManager?.GetAppByPath?.('inbox')?.ID ??
      this.appManager?.GetAppByName?.('Inbox')?.ID ??
      INBOX_APPLICATION_ID;

    // Decision A1: Session auto-adopt Inbox app when clicking the bell or opening notifications.
    this.appManager?.AdoptSessionApplication?.(inboxAppId);

    // Decision A5: Jump directly to Unified Inbox Notifications view.
    const openFallbackTab = (): void => {
      this.tabService.OpenTab({
        ApplicationId: SYSTEM_APP_ID,
        Title: 'Notifications',
        Configuration: {
          resourceType: 'Custom',
          driverClass: 'NotificationsResource',
          route: 'notifications'
        },
        IsPinned: false
      });
    };

    if (this.navigationService?.SwitchToApp) {
      void this.navigationService
        .SwitchToApp(
          inboxAppId,
          'Inbox',
          { channel: 'notifications' },
          { ReplaceQueryParams: true, ForceQueryParamDelivery: true }
        )
        .then((switched) => {
          if (switched === false) {
            openFallbackTab();
          }
        })
        .catch(() => {
          openFallbackTab();
        });
      return;
    }

    // Fallback for stripped test shells without NavigationService: open NotificationsResource redirect shim.
    openFallbackTab();
  }

  /**
   * Open the Diagnostic Bundle ("Report a Problem") dialog.
   */
  public ShowDiagnosticBundleDialog(): void {
    this.diagnosticsService?.Initialize();
    this.DiagnosticDialogOpen = true;
    this.cdr.markForCheck();
  }

  /**
   * Download a pre-reset client diagnostic bundle (.mjdiag) from the stuck-loading screen
   * before ResetApplication() clears browser caches.
   */
  public async DownloadPreResetDiagnostics(): Promise<void> {
    if (!this.diagnosticsService) return;
    this.diagnosticsService.Initialize();
    const bundle = await this.diagnosticsService.BuildClientBundle({
      note: 'Stuck startup screen (pre-reset diagnostic snapshot)'
    });
    this.diagnosticsService.DownloadClientBundle(bundle);
  }

  /**
   * Open the feedback dialog with current workspace context.
   * Captures a screenshot in the background and attaches it once ready.
   */
  async ShowFeedbackDialog(): Promise<void> {
    // Check if feedback is enabled for this org
    const enabled = await this.feedbackService.IsEnabled();
    if (!enabled) {
      return;
    }

    const config = this.workspaceManager.GetConfiguration();
    const currentPage = config?.tabs
      ?.map(t => t.title)
      .filter(Boolean)
      .join(' \u2192 ') || undefined;

    // Open dialog immediately — screenshot loads in background
    this.feedbackDialogService.OpenFeedbackDialog({ currentPage });

    // Capture screenshot in background and attach when ready
    this.captureAndAttachFeedbackScreenshot();
  }

  /**
   * Capture a screenshot in the background and attach it to the open feedback dialog.
   */
  private async captureAndAttachFeedbackScreenshot(): Promise<void> {
    try {
      let screenshot: string | undefined;
      if (this.TabContainerRef) {
        screenshot = await this.TabContainerRef.CaptureActiveThumbnail();
      }
      if (!screenshot) {
        const contentEl = document.querySelector('.shell-content') as HTMLElement
          || document.querySelector('mj-tab-container') as HTMLElement;
        if (contentEl) {
          screenshot = await this.homePinService.CaptureThumbnail(contentEl);
        }
      }
      if (screenshot) {
        this.feedbackDialogService.AttachScreenshot(screenshot);
      } else {
        this.feedbackDialogService.StopScreenshotLoading();
      }
    } catch {
      this.feedbackDialogService.StopScreenshotLoading();
    }
  }

  // ========================================
  // APP ACCESS ERROR HANDLING
  // ========================================

  /**
   * Handle app access error by showing the appropriate dialog based on the access check result.
   * IMPORTANT: This keeps the loading screen visible and does NOT navigate to any app
   * until the user makes a decision in the dialog.
   * @param appPath The app path from the URL that the user tried to access
   * @param availableApps The list of apps the user has access to (for fallback)
   */
  private async handleAppAccessError(appPath: string, availableApps: BaseApplication[]): Promise<void> {
    // Prevent showing the dialog multiple times for the same app path
    // This can happen when the applications$ observable emits multiple times during reload
    if (this.pendingAppPath === appPath) {
      return;
    }

    const accessResult = this.appManager.CheckAppAccess(appPath);
    this.pendingAppPath = appPath;
    this.pendingAppUrl = this.router.url;

    LogStatus(`App access check for "${appPath}": ${accessResult.status} - ${accessResult.message}`);

    const dialogConfig = this.mapAccessResultToDialogConfig(accessResult);

    // IMPORTANT: Keep loading screen visible while dialog is shown
    // Do NOT set any active app or create any tabs yet
    // The loading screen stays visible because we haven't called onFirstResourceLoadComplete

    // Show the dialog on top of the loading screen
    // Use setTimeout to ensure the dialog component is ready after view init
    setTimeout(() => {
      if (this.AppAccessDialog) {
        this.AppAccessDialog.show(dialogConfig);
      } else {
        // Fallback if dialog not available - redirect to a working app
        console.warn('App access dialog not available, redirecting to fallback app');
        this.redirectToFallbackApp(availableApps);
      }
    }, 0);
  }

  /**
   * Map an AppAccessResult to the dialog configuration
   */
  private mapAccessResultToDialogConfig(accessResult: AppAccessResult): AppAccessDialogConfig {
    switch (accessResult.status) {
      case 'not_found':
        return {
          type: 'not_found',
          appName: accessResult.appName
        };

      case 'inactive':
        return {
          type: 'inactive',
          appName: accessResult.appName,
          appId: accessResult.appId
        };

      case 'not_installed':
        return {
          type: 'not_installed',
          appName: accessResult.appName,
          appId: accessResult.appId
        };

      case 'disabled':
        return {
          type: 'disabled',
          appName: accessResult.appName,
          appId: accessResult.appId
        };

      case 'not_authorized':
        return {
          type: 'no_access',
          appName: accessResult.appName,
          appId: accessResult.appId
        };

      default:
        // 'accessible' shouldn't reach here, but handle it as a generic error
        return {
          type: 'no_access',
          appName: accessResult.appName
        };
    }
  }

  /**
   * Handle when user has no apps available at all by rendering the branded no-access view
   * inside the scoped Explorer shell chrome without mounting broken workspace tabs.
   */
  private async handleNoAppsAvailable(): Promise<void> {
    LogStatus('User has no applications available');

    this.ActiveApp = null;
    this.HasZeroApplicationGrants = true;
    this.IsRefreshingAccess = false;
    this.shellChromePolicyService?.Refresh({
      provider: this.getProviderSafe(),
      sessionRestrictedToApplicationId: this.authBase.GetSessionScope()?.restrictedToApplicationId ?? null,
    });
    this.invalidateChromeFlags();
    if (this.userMenu) {
      this.userMenu.UpdateContext({
        showAdminMenuItems: this.ShowAdminMenuItems,
      });
      this.refreshMenuElements();
    }

    // Stop loading animation and surface the branded no-access state
    this.stopLoadingAnimation();
    this.Loading = false;
    this.cdr.detectChanges();
  }

  /**
   * Re-evaluates application grants when the user triggers Refresh Access from `ShellNoAccessComponent`.
   */
  public async OnRefreshNoAccessGrants(): Promise<void> {
    if (this.IsRefreshingAccess) {
      return;
    }

    this.IsRefreshingAccess = true;
    this.NoAccessRefreshError = '';
    this.cdr.markForCheck();

    try {
      const engine = this.resolveUserInfoEngineForShell();
      await engine.Config(true);
      await this.appManager.ReloadUserApplications();
      this.shellChromePolicyService?.Refresh({
        provider: this.getProviderSafe(),
        sessionRestrictedToApplicationId: this.authBase.GetSessionScope()?.restrictedToApplicationId ?? null,
      });
      this.invalidateChromeFlags();

      const updatedApps = this.appManager.GetAllApps();
      if (updatedApps.length === 0) {
        this.HasZeroApplicationGrants = true;
        this.NoAccessRefreshError = 'No application access has been assigned yet.';
      } else {
        this.HasZeroApplicationGrants = false;
        this.NoAccessRefreshError = '';
        this.cdr.detectChanges();
        if (!this.appManager.GetActiveApp()) {
          await this.openLandingApp(updatedApps);
        }
      }
    } catch (error) {
      this.NoAccessRefreshError = error instanceof Error
        ? error.message
        : 'Unable to refresh access right now. Please try again.';
    } finally {
      this.IsRefreshingAccess = false;
      this.cdr.markForCheck();
    }
  }

  private resolveUserInfoEngineForShell(): UserInfoEngine {
    try {
      const provider = this.getProviderSafe();
      if (provider && provider.InstanceConnectionString) {
        return UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine;
      }
    } catch {
      // Fall back to default singleton in isolated harnesses
    }
    return UserInfoEngine.Instance;
  }

  /**
   * Handle Golden Layout initialization failure
   */
  HandleLayoutError(): void {
    LogStatus('Golden Layout initialization failed');

    const availableApps = this.appManager.GetAllApps();
    if (availableApps.length > 0) {
      setTimeout(() => {
        if (this.AppAccessDialog) {
          this.AppAccessDialog.show({ type: 'layout_error' });
        } else {
          // Direct redirect if dialog not available
          this.redirectToFallbackApp(availableApps);
        }
      }, 0);
    }
  }

  /** @deprecated Use {@link HandleLayoutError}. */
  handleLayoutError(): void {
    return this.HandleLayoutError();
  }

  /**
   * Handle dialog result (install, enable, or redirect)
   */
  async OnAppAccessDialogResult(result: AppAccessDialogResult): Promise<void> {
    const availableApps = this.appManager.GetAllApps();

    switch (result.action) {
      case 'install':
        if (result.appId) {
          await this.installAndNavigateToApp(result.appId);
        }
        break;

      case 'enable':
        if (result.appId) {
          await this.enableAndNavigateToApp(result.appId);
        }
        break;

      case 'redirect':
      case 'dismissed':
      default:
        this.redirectToFallbackApp(availableApps);
        break;
    }
  }

  /** @deprecated Use {@link OnAppAccessDialogResult}. */
  async onAppAccessDialogResult(result: AppAccessDialogResult): Promise<void> {
    return this.OnAppAccessDialogResult(result);
  }

  /**
   * Install an app for the user and navigate to it
   */
  private async installAndNavigateToApp(appId: string): Promise<void> {
    // Clear pendingAppPath to allow fresh handling after installation
    this.pendingAppPath = null;
    const link = this.takePendingDeepLink();

    try {
      const userApp = await this.appManager.InstallAppForUser(appId);

      if (userApp) {
        if (link) {
          this.reopenPage(link);
          return;
        }

        // Force refresh the app list to ensure the new app is in the observable
        await this.appManager.ReloadUserApplications();

        // App added successfully - wait for observable to sync then navigate
        await this.waitForAppAndNavigate(appId);

        } else {
        
          console.error('[ShellComponent] Failed to add application');
          this.AppAccessDialog?.completeProcessing();
          this.redirectToFallbackApp(this.appManager.GetAllApps());
      }
    } catch (error) {
      console.error('Error adding app:', error);
      this.AppAccessDialog?.completeProcessing();
      this.redirectToFallbackApp(this.appManager.GetAllApps());
    }
  }

  /**
   * Enable a disabled app for the user and navigate to it
   */
  private async enableAndNavigateToApp(appId: string): Promise<void> {
    const link = this.takePendingDeepLink();

    try {
      const success = await this.appManager.EnableAppForUser(appId);

      if (success) {
        if (link) {
          this.reopenPage(link);
          return;
        }

        // App enabled successfully - wait for observable to sync then navigate
        await this.waitForAppAndNavigate(appId);
      } else {
        this.AppAccessDialog?.completeProcessing();
        this.redirectToFallbackApp(this.appManager.GetAllApps());
      }
    } catch (error) {
      console.error('Error enabling app:', error);
      this.AppAccessDialog?.completeProcessing();
      this.redirectToFallbackApp(this.appManager.GetAllApps());
    }
  }

  /**
   * Takes the link that led to the app-access dialog, or null when it named only the app (`/app/x`), whose
   * default tab is then the right place to land. Taking clears it, so it is used once.
   */
  private takePendingDeepLink(): string | null {
    const url = this.pendingAppUrl;
    this.pendingAppUrl = null;
    return url && !/^\/app\/[^/?#]+\/?$/.test(url) ? url : null;
  }

  /**
   * Loads the page again on `url`, so the link takes the same path as for a user who already had the app.
   * Setting `location.href` would not reload when the address is already `url` and has a fragment.
   */
  private reopenPage(url: string): void {
    this.browserLocation.replaceState(url);
    location.reload();
  }

  /**
   * Wait for an app to appear in the applications observable and then navigate to it.
   * This handles the async nature of observable updates after install/enable.
   */
  private async waitForAppAndNavigate(appId: string, maxWaitMs: number = 3000): Promise<void> {
    const startTime = Date.now();
    const pollInterval = 100;

    // Poll for the app to appear in the observable
    while (Date.now() - startTime < maxWaitMs) {
      const app = this.appManager.GetAppById(appId);
      if (app) {
        await this.navigateToApp(app);
        this.AppAccessDialog?.completeProcessing();
        return;
      }
      // Wait a bit before checking again
      await new Promise(resolve => setTimeout(resolve, pollInterval));
    }

    // Timeout - try to get from system apps as fallback
    const systemApp = this.appManager.GetAllSystemApps().find(a => UUIDsEqual(a.ID, appId));
    if (systemApp) {
      await this.navigateToApp(systemApp);
      this.AppAccessDialog?.completeProcessing();
    } else {
      console.warn(`[ShellComponent] App ${appId} not found after waiting, redirecting to fallback app`);
      this.AppAccessDialog?.completeProcessing();
      this.redirectToFallbackApp(this.appManager.GetAllApps());
    }
  }

  /**
   * Navigate to a specific app and create its default tab
   */
  private async navigateToApp(app: BaseApplication): Promise<void> {
    await this.appManager.SetActiveApp(app.ID);

    const existingTabs = this.workspaceManager.GetAppTabs(app.ID);
    if (existingTabs.length === 0) {
      const tabRequest = await app.CreateDefaultTab();
      if (tabRequest) {
        this.tabService.OpenTab(tabRequest);
      }
    }

    // Update URL to reflect the new app
    this.router.navigateByUrl(this.appManager.GetAppUrl(app));
  }

  /** Case-insensitive UUID check whether an app is the currently active app. */
  public IsActiveApp(app: BaseApplication): boolean {
    return UUIDsEqual(app.ID, this.ActiveApp?.ID);
  }

  /**
   * Candidate order for landing and fallback navigation: the declared-default app
   * first (lowest Application.DefaultSequence — Home ships at -1), then the rest of
   * the user's apps in their Sequence order.
   */
  private landingCandidates(apps: BaseApplication[]): BaseApplication[] {
    const landingApp = this.appManager.GetDefaultLandingApp();
    if (!landingApp) {
      return [...apps];
    }
    return [landingApp, ...apps.filter(a => !UUIDsEqual(a.ID, landingApp.ID))];
  }

  /**
   * Open the app a bare-root session should land on, falling through to the next
   * candidate when one cannot open. Each candidate must produce a default tab BEFORE
   * it is activated — activation hands the session to that app, and an app whose
   * default tab cannot be built would otherwise become a dead entry point with no way
   * back (the loading screen never clears and the user cannot navigate away). The
   * actual tab opening still happens in the ActiveApp subscription.
   */
  private async openLandingApp(apps: BaseApplication[]): Promise<void> {
    for (const candidate of this.landingCandidates(apps)) {
      try {
        // CreateDefaultTab() runs TWICE on this path by design: once here as a pure
        // validation probe (the result is discarded), and again in the ActiveApp
        // subscription, which opens the tab. That's safe while CreateDefaultTab stays
        // a side-effect-free builder over cached nav items — if it ever gains side
        // effects, this validate-then-rebuild pattern must change with it.
        const tabRequest = await candidate.CreateDefaultTab();
        if (!tabRequest) {
          LogError(`Landing app "${candidate.Name}" could not create a default tab, trying next candidate`);
          continue;
        }
        await this.appManager.SetActiveApp(candidate.ID);
        return;
      } catch (error) {
        LogError(`Landing app "${candidate.Name}" failed to activate, trying next candidate:`, undefined,
          error instanceof Error ? error.message : String(error));
      }
    }

    // Every candidate failed — surface a terminal dialog instead of hanging the loading screen
    LogError('No application could be opened as the landing app');
    await this.handleNoAppsAvailable();
  }

  /**
   * Redirect to a working app (fallback used by the app-access dialogs): declared-default
   * app first, then the rest of the user's apps in order. Gives up on the link that led here, so that
   * adding another app later does not reopen it.
   */
  private async redirectToFallbackApp(apps: BaseApplication[]): Promise<void> {
    this.pendingAppUrl = null;
    for (const app of this.landingCandidates(apps)) {
      try {
        await this.navigateToApp(app);
        return;
      } catch (error) {
        LogError(`Fallback navigation to "${app.Name}" failed, trying next candidate:`, undefined,
          error instanceof Error ? error.message : String(error));
      }
    }

    // No apps available - this shouldn't happen, but handle gracefully
    this.Loading = false;
    this.cdr.detectChanges();
  }
}

/** Shared empty array so RegionInputs memoization stays stable when regionNavState is null. */
const EMPTY_NAV_ITEMS: NavItem[] = [];

/** Value equality for the data half of two contexts. Commands are closures and are ignored. */
function regionContextsEqual(a: AppShellContext, b: AppShellContext): boolean {
  return a.ActiveApp === b.ActiveApp
    && a.NavItems === b.NavItems
    && a.ActiveNavItem === b.ActiveNavItem
    && a.UserName === b.UserName
    && a.UserEmail === b.UserEmail
    && a.UserImageURL === b.UserImageURL
    && a.CanShowAppSwitcher === b.CanShowAppSwitcher
    && a.CanShowNavBarApps === b.CanShowNavBarApps
    && a.UnreadNotificationCount === b.UnreadNotificationCount
    && chromeFlagsEqual(a.ChromeFlags, b.ChromeFlags);
}

/** Value equality for ShellChromeFlags (pre-load reads return fresh objects). */
function chromeFlagsEqual(a: Readonly<ShellChromeFlags>, b: Readonly<ShellChromeFlags>): boolean {
  if (a === b) {
    return true;
  }
  const keysA = Object.keys(a) as Array<keyof ShellChromeFlags>;
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}
