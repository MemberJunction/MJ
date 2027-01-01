/*
 * Public API Surface 
 */

export * from './lib/generic/resource-container-component';

export * from './lib/resource-wrappers/dashboard-resource.component'
export * from './lib/dashboard-preferences-dialog/dashboard-preferences-dialog.component'
export * from './lib/resource-wrappers/record-resource.component'
// export * from './lib/resource-wrappers/resource-wrappers-loader'
export * from './lib/resource-wrappers/search-results-resource.component'
export * from './lib/resource-wrappers/view-resource.component'
export * from './lib/resource-wrappers/list-detail-resource.component'
export * from './lib/resource-wrappers/library-agent-context'
export * from './lib/resource-wrappers/conversations-lazy-config'
export * from './lib/resource-wrappers/livekit-lazy-config'
export * from './lib/resource-wrappers/lazy-dashboard-copilot-chat.component';

// Command Palette (only component and service, no module)
export * from './lib/command-palette/command-palette.component';
export * from './lib/command-palette/command-palette.service';

// New Shell Module (New Explorer UX)
export * from './lib/shell/shell.module'
export * from './lib/shell/shell.component'
export * from './lib/shell/shell-chrome-policy'
export * from './lib/shell/services/shell-chrome-policy.service'
export * from './lib/shell/app-shell-region'
export * from './lib/shell/app-shell-layout-resolver'
export * from './lib/shell/components/record-open/records-hub-pill.component'
export * from './lib/shell/components/no-access/shell-no-access.component'
export * from './lib/single-record/single-record.component'
export * from './lib/single-search-result/single-search-result.component'
export * from './lib/single-dashboard/single-dashboard.component'
export * from './lib/single-dashboard/Components/add-item/add-item.component'
export * from './lib/single-dashboard/Components/delete-item/delete-item.component'
export * from './lib/single-dashboard/Components/edit-dashboard/edit-dashboard.component'
export * from './lib/single-list-detail/single-list-detail.component'
export * from './lib/user-profile/user-profile.component'
export * from './lib/user-notifications/user-notifications.component';
export * from './lib/user-notifications/notification-action.helpers';
export * from './lib/shell/components/header/notification-popover.component';
export * from './lib/guards/auth-guard.service';
export * from './lib/guards/app-lock-guard.service';
export * from './lib/guards/entities.guard';

export * from './lib/single-query/single-query.component'
export * from './lib/resource-wrappers/query-resource.component'

// Validation services
export * from './lib/services/system-validation.service'
export * from './lib/services/startup-validation.service'

// Server connectivity
export * from './lib/services/server-connectivity.service'
export * from './lib/services/desktop-shell-integration.service'
export * from './lib/services/desktop-companion-sync.service'
export * from './lib/server-connectivity/server-connectivity-banner.component'
export * from './lib/template-user/template-user-banner.component';

// Lazy loading infrastructure
export * from './lib/services/lazy-module-registry'
export * from './generated/lazy-feature-config'
export * from './lib/system-validation/system-validation-banner.component'

// User Menu Plugin System
export * from './lib/user-menu'

// Generic Authorization-Gated User Impersonation
export * from './lib/user-impersonation'

// About Dialog
export * from './lib/about/about-dialog.component'
export * from './lib/shell/services/about-dialog.service'

// Profile Dialog (Identity Card)
export * from './lib/profile/profile-dialog.component'
export * from './lib/shell/services/profile-dialog.service'

// OAuth Module
export * from './lib/oauth/oauth.module'
export * from './lib/oauth/oauth-callback.component'
export * from './lib/oauth/connected-account-oauth-consent-handler'

// Routing Module - must be imported directly in root app module
export * from './app-routing.module'

export * from './module';
// Unified Ctrl+K command palette (OmnibarProvider registry + palette component)
export * from './lib/omnibar/index';
export * from './lib/public-guest/public-artifact-guest.component';
export * from './lib/public-guest/public-meeting-guest.component';
export * from './lib/public-guest/public-booking-guest.component';
// Guided Tours Host
export * from './lib/tours/explorer-tour-host.service';
export * from './lib/resource-wrappers/file-browser-resource.component';
export {
  BaseMeetingFollowUpTaskWriter,
  CORE_MEETING_FOLLOW_UP_TASK_WRITER_KEY,
  DEFAULT_MEETING_FOLLOW_UP_TASK_WRITER_LAZY_KEY,
  CoreMeetingFollowUpTaskWriter,
  ExecuteMeetProposedActionAsTask,
  MEET_ACTION_TASK_TYPE_NAMES,
  MEET_PROPOSAL_DECISIONS_SETTING_PREFIX,
  MeetProposedActionLedger,
  ResolveMeetingFollowUpTaskWriter,
  ResolveMeetingFollowUpTaskWriterAsync,
  type IBaseMeetingFollowUpTaskWriter,
  type MeetActionExecutionResult,
  type MeetingFollowUpTaskInput,
  type MeetProposalSettingsStore,
} from './lib/resource-wrappers/meet-ai-memory-operations';
export * from './lib/shell/components/meet-floating-pip/meet-floating-pip.component';
