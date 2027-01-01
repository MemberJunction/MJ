import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { LogError, RunView } from '@memberjunction/core';
import {
  MessagingAppEngine,
  MJUserNotificationTypeEntity,
  MJUserNotificationPreferenceEntity,
  MJUserPushDeviceEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { SharedService } from '@memberjunction/ng-shared';
import { OSNotificationService } from '@memberjunction/ng-notifications';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';

import { BaseAngularComponent } from '@memberjunction/ng-base-types';

type DevicePrivacyMode = NonNullable<MJUserPushDeviceEntity['NotificationPrivacyMode']>;

const DELIVERY_PREFS_SETTING_KEY = 'mj.notifications.deliveryPrefs.v1';
const PAUSE_ONE_HOUR_MS = 60 * 60 * 1000; // 1-hour quick snooze duration for OS & Mobile Push alerts

interface DeliveryPrefsModel {
  QuietHours: {
    Enabled: boolean;
    StartLocalTime: string;
    EndLocalTime: string;
    Timezone: string;
    AllowHighPriorityBypass: boolean;
  };
  PausedUntilIso: string | null;
  PrivacyMode: DevicePrivacyMode;
  SmartActiveDeviceSuppression: {
    Enabled: boolean;
    GraceWindowSeconds: number;
  };
  DesktopResident: {
    KeepRunningInBackground: boolean;
    LaunchAtLogin: boolean;
  };
}

/**
 * View model for managing notification preferences in the UI.
 * Combines notification type definition with user's current preferences and change tracking.
 */
interface NotificationPreferenceViewModel {
  /** The notification type definition (read-only) */
  type: MJUserNotificationTypeEntity;
  /** User's existing preference record, or null if not yet set */
  preference: MJUserNotificationPreferenceEntity | null;
  /** Current state: In-app notifications enabled */
  inAppEnabled: boolean;
  /** Current state: Email notifications enabled */
  emailEnabled: boolean;
  /** Current state: SMS notifications enabled */
  smsEnabled: boolean;
  /** Current state: Mobile push notifications (Push channel — iOS/Android) enabled */
  pushEnabled: boolean;
  /** Current state: Desktop / Browser OS notifications (Electron + Browser + Web Push) enabled */
  desktopOSEnabled: boolean;
  /** Current state: chat app direct messages (Messaging channel) enabled */
  messagingEnabled: boolean;
  /** Whether this preference has been modified by the user */
  changed: boolean;
  /** Original value for rollback: In-app enabled state */
  originalInAppEnabled: boolean;
  /** Original value for rollback: Email enabled state */
  originalEmailEnabled: boolean;
  /** Original value for rollback: SMS enabled state */
  originalSmsEnabled: boolean;
  /** Original value for rollback: Mobile push enabled state */
  originalPushEnabled: boolean;
  /** Original value for rollback: Desktop / Browser OS enabled state */
  originalDesktopOSEnabled: boolean;
  /** Original value for rollback: chat app direct messages enabled state */
  originalMessagingEnabled: boolean;
}

/**
 * Component for managing user notification preferences.
 *
 * Displays notification types with configurable delivery channels (in-app, email, SMS, chat app direct messages).
 * Users can customize which channels they want to receive notifications through,
 * unless the notification type restricts user customization.
 *
 * Uses Material Design 3 (MD3) styling principles for consistent, accessible UI.
 *
 * Data flow:
 * - Asks the server which chat apps send notifications; the Chat Apps channel shows only when there is one
 * - Loads notification types from UserInfoEngine (global cache)
 * - Loads user preferences from UserInfoEngine (per-user cache)
 * - Saves preferences using transaction groups for batch updates
 */
@Component({
  standalone: false,
  selector: 'mj-notification-preferences',
  templateUrl: './notification-preferences.component.html',
  styleUrls: ['./notification-preferences.component.css'],
})
export class NotificationPreferencesComponent extends BaseAngularComponent implements OnInit {
  Loading = true;

  /** @deprecated Use {@link Loading}. */
  get loading() {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  set loading(value) {
    this.Loading = value;
  }
  saving = false;
  ViewModels: NotificationPreferenceViewModel[] = [];

  /** @deprecated Use {@link ViewModels}. */
  get viewModels(): NotificationPreferenceViewModel[] {
    return this.ViewModels;
  }
  /** @deprecated Use {@link ViewModels}. */
  set viewModels(value: NotificationPreferenceViewModel[]) {
    this.ViewModels = value;
  }
  HasChanges = false;

  /** Names of the chat apps that the server sends notifications with, for example `Teams`. */
  ChatAppNames: string[] = [];

  /** True when the server has a chat app, so the Chat Apps channel is shown. */
  get ShowChatApps(): boolean {
    return this.ChatAppNames.length > 0;
  }

  /** @deprecated Use {@link HasChanges}. */
  get hasChanges() {
    return this.HasChanges;
  }
  /** @deprecated Use {@link HasChanges}. */
  set hasChanges(value) {
    this.HasChanges = value;
  }

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly osNotifications = inject(OSNotificationService, { optional: true });

  /** Active push device registrations owned by the current user (`MJ: User Push Devices`). */
  public RegisteredDevices: MJUserPushDeviceEntity[] = [];
  public LoadingDevices = false;
  public RevokingDeviceId: string | null = null;

  /** Per-user delivery ergonomics persisted via `UserInfoEngine` (`mj.notifications.deliveryPrefs.v1`). */
  public DeliveryPrefs: DeliveryPrefsModel = this.createDefaultDeliveryPrefs();

  /** Org-wide minimum lock-screen privacy floor reported by the server (`GetNotificationClientConfig`). */
  public get OrgMinPrivacyMode(): DevicePrivacyMode {
    return this.osNotifications?.CurrentWebPushConfig?.MinPrivacyMode ?? 'Full';
  }

  /** True when disruptive alerts are currently snoozed/paused. */
  public get IsAlertsPaused(): boolean {
    if (!this.DeliveryPrefs.PausedUntilIso) {
      return false;
    }
    const ms = Date.parse(this.DeliveryPrefs.PausedUntilIso);
    return Number.isFinite(ms) && ms > Date.now();
  }

  constructor(private sharedService: SharedService) {
    super();
  }

  /**
   * Angular lifecycle hook - initializes the component by loading notification preferences.
   */
  async ngOnInit(): Promise<void> {
    await this.loadData();
  }

  /**
   * Loads notification types and user preferences from UserInfoEngine.
   * Builds view models by merging type defaults with user preferences.
   * Sorts types by Priority (ascending), then Name (alphabetical).
   * @private
   */
  private async loadData(): Promise<void> {
    try {
      this.Loading = true;
      const chatAppNames = this.loadChatAppNames();

      // UserInfoEngine is auto-configured via @RegisterForStartup()
      // NotificationEngine (server-side) loads notification types into global cache
      // UserInfoEngine provides a getter to access them from both client and server

      // Get notification types from UserInfoEngine, sorted client-side
      const types = [...UserInfoEngine.Instance.NotificationTypes].sort((a, b) => {
        const priorityA = a.Priority ?? 999;
        const priorityB = b.Priority ?? 999;
        if (priorityA !== priorityB) {
          return priorityA - priorityB;
        }
        return a.Name.localeCompare(b.Name);
      });

      // Get preferences from UserInfoEngine (entity objects - can be mutated)
      const prefs = UserInfoEngine.Instance.NotificationPreferences;

      // Build view models from cached data
      this.ViewModels = types.map((type) => {
        const existingPref = prefs.find((p) => UUIDsEqual(p.NotificationTypeID, type.ID));

        // Get channel values: user preference > type default
        const inAppEnabled = existingPref?.InAppEnabled ?? type.DefaultInApp ?? true;
        const emailEnabled = existingPref?.EmailEnabled ?? type.DefaultEmail ?? false;
        const smsEnabled = existingPref?.SMSEnabled ?? type.DefaultSMS ?? false;
        const pushEnabled = existingPref?.PushEnabled ?? type.DefaultPush ?? false;
        const desktopOSEnabled = existingPref?.DesktopOSEnabled ?? type.DefaultDesktopOS ?? false;
        const messagingEnabled = existingPref?.MessagingEnabled ?? type.DefaultMessaging ?? false;

        return {
          type,
          preference: existingPref || null,
          inAppEnabled,
          emailEnabled,
          smsEnabled,
          pushEnabled,
          desktopOSEnabled,
          messagingEnabled,
          changed: false,
          originalInAppEnabled: inAppEnabled,
          originalEmailEnabled: emailEnabled,
          originalSmsEnabled: smsEnabled,
          originalPushEnabled: pushEnabled,
          originalDesktopOSEnabled: desktopOSEnabled,
          originalMessagingEnabled: messagingEnabled,
        };
      });

      this.loadDeliveryPreferencesFromEngine();
      this.ChatAppNames = await chatAppNames;
      await this.loadRegisteredDevices();
      this.Loading = false;
    } catch (error: unknown) {
      this.Loading = false;
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.sharedService.CreateSimpleNotification(`Failed to load notification preferences: ${message}`, 'error', 3000);
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Reads active messaging provider names from MessagingAppEngine. Returns an empty list on error. */
  private async loadChatAppNames(): Promise<string[]> {
    try {
      await MessagingAppEngine.Instance.Config(false, undefined, this.ProviderToUse);
      const names = new Set<string>();
      for (const app of MessagingAppEngine.Instance.Apps) {
        if (app.Status === 'Active') {
          const providerName = app.CommunicationProvider ?? MessagingAppEngine.Instance.ProviderByID(app.CommunicationProviderID)?.Name;
          if (providerName) {
            names.add(providerName);
          }
        }
      }
      return [...names];
    } catch (error: unknown) {
      LogError(`Could not load messaging apps: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /**
   * Called when a user toggles any delivery channel checkbox.
   * Updates the view model's changed flag by comparing current state to original values.
   * Sets the global hasChanges flag to show/hide the save/cancel buttons.
   * @param vm The view model for the notification type being modified
   */
  OnChannelChange(vm: NotificationPreferenceViewModel): void {
    vm.changed =
      vm.inAppEnabled !== vm.originalInAppEnabled ||
      vm.emailEnabled !== vm.originalEmailEnabled ||
      vm.smsEnabled !== vm.originalSmsEnabled ||
      vm.pushEnabled !== vm.originalPushEnabled ||
      vm.desktopOSEnabled !== vm.originalDesktopOSEnabled ||
      vm.messagingEnabled !== vm.originalMessagingEnabled;
    this.HasChanges = this.ViewModels.some((v) => v.changed);
  }

  /** @deprecated Use {@link OnChannelChange}. */
  onChannelChange(vm: NotificationPreferenceViewModel): void {
    return this.OnChannelChange(vm);
  }

  /**
   * Saves all changed notification preferences using a transaction group for batch updates.
   * Creates new preference records for types that don't have existing preferences.
   * Updates the Enabled field based on whether any channel is enabled.
   * Shows success/error notification on completion.
   * @returns Promise that resolves when save is complete
   */
  async save(): Promise<void> {
    try {
      this.saving = true;
      const md = this.ProviderToUse;
      const currentUser = md.CurrentUser;
      const transGroup = await md.CreateTransactionGroup();

      let allQueued = true;
      for (const vm of this.ViewModels.filter((v) => v.changed)) {
        let pref = vm.preference;

        if (!pref) {
          // Create new preference record
          pref = await md.GetEntityObject<MJUserNotificationPreferenceEntity>('MJ: User Notification Preferences');
          pref.UserID = currentUser.ID;
          pref.NotificationTypeID = vm.type.ID;
          vm.preference = pref;
        }

        // Set Enabled based on whether any channel is enabled
        pref.Enabled =
          vm.inAppEnabled ||
          vm.emailEnabled ||
          vm.smsEnabled ||
          vm.pushEnabled ||
          vm.desktopOSEnabled ||
          vm.messagingEnabled;

        // Set the boolean channel fields
        pref.InAppEnabled = vm.inAppEnabled;
        pref.EmailEnabled = vm.emailEnabled;
        pref.SMSEnabled = vm.smsEnabled;
        pref.PushEnabled = vm.pushEnabled;
        pref.DesktopOSEnabled = vm.desktopOSEnabled;
        pref.MessagingEnabled = vm.messagingEnabled;
        pref.TransactionGroup = transGroup;
        const queued = await pref.Save();
        if (!queued) {
          allQueued = false;
          break;
        }
      }

      const success = allQueued ? await transGroup.Submit() : false;

      if (success) {
        // Cache refresh happens automatically in MJUserNotificationPreferenceEntityExtended.Save()

        // Update original values
        this.ViewModels.forEach((vm) => {
          vm.originalInAppEnabled = vm.inAppEnabled;
          vm.originalEmailEnabled = vm.emailEnabled;
          vm.originalSmsEnabled = vm.smsEnabled;
          vm.originalPushEnabled = vm.pushEnabled;
          vm.originalDesktopOSEnabled = vm.desktopOSEnabled;
          vm.originalMessagingEnabled = vm.messagingEnabled;
          vm.changed = false;
        });

        this.HasChanges = false;
        this.sharedService.CreateSimpleNotification('Notification preferences saved successfully', 'success', 2500);
      } else {
        throw new Error('Failed to save preferences');
      }

      this.saving = false;
    } catch (error: unknown) {
      this.saving = false;
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.sharedService.CreateSimpleNotification(`Failed to save preferences: ${message}`, 'error', 3000);
    }
  }

  /**
   * Cancels all unsaved changes and reverts to original values.
   * Resets the changed flag on all view models and hides the action buttons.
   */
  cancel(): void {
    // Revert changes
    this.ViewModels.forEach((vm) => {
      vm.inAppEnabled = vm.originalInAppEnabled;
      vm.emailEnabled = vm.originalEmailEnabled;
      vm.smsEnabled = vm.originalSmsEnabled;
      vm.pushEnabled = vm.originalPushEnabled;
      vm.desktopOSEnabled = vm.originalDesktopOSEnabled;
      vm.messagingEnabled = vm.originalMessagingEnabled;
      vm.changed = false;
    });
    this.HasChanges = false;
  }

  /** Persists updated Quiet Hours / Privacy Mode / Smart Suppression via UserInfoEngine. */
  public OnDeliveryPrefsChange(): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced(
        DELIVERY_PREFS_SETTING_KEY,
        JSON.stringify(this.DeliveryPrefs),
      );
    } catch (error: unknown) {
      LogError(`Failed to persist delivery preferences: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.cdr.markForCheck();
  }

  /** Temporarily pauses OS and Mobile Push notifications for 1 hour. */
  public OnPauseForOneHour(): void {
    this.DeliveryPrefs.PausedUntilIso = new Date(Date.now() + PAUSE_ONE_HOUR_MS).toISOString();
    this.OnDeliveryPrefsChange();
  }

  /** Clears any active pause/snooze immediately. */
  public OnResumeAlerts(): void {
    this.DeliveryPrefs.PausedUntilIso = null;
    this.OnDeliveryPrefsChange();
  }

  /** Updates the per-device lock-screen privacy override on a registered push device. */
  public async OnDevicePrivacyChange(
    device: MJUserPushDeviceEntity,
    rawMode: string,
  ): Promise<void> {
    const nextMode: MJUserPushDeviceEntity['NotificationPrivacyMode'] =
      rawMode === 'Full' || rawMode === 'TitleOnly' || rawMode === 'Generic' ? rawMode : null;
    device.NotificationPrivacyMode = nextMode;
    const saved = await device.Save();
    if (saved) {
      this.sharedService.CreateSimpleNotification('Device privacy setting updated', 'success', 2000);
    } else {
      this.sharedService.CreateSimpleNotification(
        `Failed to update device privacy: ${device.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        'error',
        3000,
      );
    }
    this.cdr.markForCheck();
  }

  /** Revokes a registered push device by marking `IsActive = false` (and unsubscribing PushManager if it is this browser). */
  public async OnRevokeDevice(device: MJUserPushDeviceEntity): Promise<void> {
    this.RevokingDeviceId = device.ID;
    this.cdr.markForCheck();
    try {
      if (device.Provider === 'WebPush' && this.osNotifications && typeof this.osNotifications.GetCurrentWebPushEndpoint === 'function') {
        const currentEndpoint = await this.osNotifications.GetCurrentWebPushEndpoint();
        if (currentEndpoint && device.DeviceToken?.trim() === currentEndpoint) {
          await this.osNotifications.UnsubscribeWebPush({ Provider: this.ProviderToUse });
        }
      }
      device.IsActive = false;
      const saved = await device.Save();
      if (saved) {
        this.RegisteredDevices = this.RegisteredDevices.filter((d) => !UUIDsEqual(d.ID, device.ID));
        this.sharedService.CreateSimpleNotification('Device revoked from push notifications', 'success', 2500);
      } else {
        this.sharedService.CreateSimpleNotification(
          `Failed to revoke device: ${device.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          'error',
          3000,
        );
      }
    } finally {
      this.RevokingDeviceId = null;
      this.cdr.markForCheck();
    }
  }

  /** Returns a Font Awesome icon class for a registered push device's platform. */
  public GetDevicePlatformIcon(platform: MJUserPushDeviceEntity['Platform']): string {
    switch (platform) {
      case 'iOS':
      case 'Android':
        return 'fa-solid fa-mobile-screen-button';
      case 'Desktop':
        return 'fa-solid fa-desktop';
      case 'Web':
      default:
        return 'fa-solid fa-globe';
    }
  }

  private async loadRegisteredDevices(): Promise<void> {
    const userId = this.ProviderToUse?.CurrentUser?.ID;
    if (!userId) {
      this.RegisteredDevices = [];
      return;
    }
    this.LoadingDevices = true;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<MJUserPushDeviceEntity>({
        EntityName: 'MJ: User Push Devices',
        ExtraFilter: `UserID='${EscapeSQLString(userId)}' AND IsActive=1`,
        OrderBy: 'LastSeenAt DESC',
        ResultType: 'entity_object',
      });
      this.RegisteredDevices = res.Success && Array.isArray(res.Results) ? res.Results : [];
    } catch {
      this.RegisteredDevices = [];
    } finally {
      this.LoadingDevices = false;
    }
  }

  private loadDeliveryPreferencesFromEngine(): void {
    const defaults = this.createDefaultDeliveryPrefs();
    try {
      const raw = UserInfoEngine.Instance.GetSetting(DELIVERY_PREFS_SETTING_KEY);
      if (!raw) {
        this.DeliveryPrefs = defaults;
        return;
      }
      const parsed = JSON.parse(raw) as Partial<DeliveryPrefsModel>;
      this.DeliveryPrefs = {
        QuietHours: {
          Enabled: parsed.QuietHours?.Enabled === true,
          StartLocalTime: parsed.QuietHours?.StartLocalTime || defaults.QuietHours.StartLocalTime,
          EndLocalTime: parsed.QuietHours?.EndLocalTime || defaults.QuietHours.EndLocalTime,
          Timezone: parsed.QuietHours?.Timezone || defaults.QuietHours.Timezone,
          AllowHighPriorityBypass: parsed.QuietHours?.AllowHighPriorityBypass === true,
        },
        PausedUntilIso: typeof parsed.PausedUntilIso === 'string' ? parsed.PausedUntilIso : null,
        PrivacyMode:
          parsed.PrivacyMode === 'Full' || parsed.PrivacyMode === 'TitleOnly' || parsed.PrivacyMode === 'Generic'
            ? parsed.PrivacyMode
            : defaults.PrivacyMode,
        SmartActiveDeviceSuppression: {
          Enabled:
            typeof parsed.SmartActiveDeviceSuppression?.Enabled === 'boolean'
              ? parsed.SmartActiveDeviceSuppression.Enabled
              : defaults.SmartActiveDeviceSuppression.Enabled,
          GraceWindowSeconds:
            typeof parsed.SmartActiveDeviceSuppression?.GraceWindowSeconds === 'number'
              ? parsed.SmartActiveDeviceSuppression.GraceWindowSeconds
              : defaults.SmartActiveDeviceSuppression.GraceWindowSeconds,
        },
        DesktopResident: {
          KeepRunningInBackground:
            typeof parsed.DesktopResident?.KeepRunningInBackground === 'boolean'
              ? parsed.DesktopResident.KeepRunningInBackground
              : defaults.DesktopResident.KeepRunningInBackground,
          LaunchAtLogin:
            typeof parsed.DesktopResident?.LaunchAtLogin === 'boolean'
              ? parsed.DesktopResident.LaunchAtLogin
              : defaults.DesktopResident.LaunchAtLogin,
        },
      };
    } catch {
      this.DeliveryPrefs = defaults;
    }
  }

  private createDefaultDeliveryPrefs(): DeliveryPrefsModel {
    let detectedTz = 'UTC';
    try {
      detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      detectedTz = 'UTC';
    }
    return {
      QuietHours: {
        Enabled: false,
        StartLocalTime: '22:00',
        EndLocalTime: '07:00',
        Timezone: detectedTz,
        AllowHighPriorityBypass: false,
      },
      PausedUntilIso: null,
      PrivacyMode: 'Full',
      SmartActiveDeviceSuppression: {
        Enabled: true,
        GraceWindowSeconds: 60,
      },
      DesktopResident: {
        KeepRunningInBackground: true,
        LaunchAtLogin: false,
      },
    };
  }

  /**
   * Gets the Font Awesome icon class for a notification type.
   * Used for MD3 dynamic icon styling in the card header.
   * @param type The notification type entity
   * @returns Font Awesome icon class (e.g., 'fa-bell'), defaults to 'fa-bell' if not specified
   */
  GetTypeIcon(type: MJUserNotificationTypeEntity): string {
    return type.Icon || 'fa-bell';
  }

  /** @deprecated Use {@link GetTypeIcon}. */
  getTypeIcon(type: MJUserNotificationTypeEntity): string {
    return this.GetTypeIcon(type);
  }

  /**
   * Gets the color hex code for a notification type.
   * Used for MD3 dynamic color styling (icon background, border accent).
   * @param type The notification type entity
   * @returns Hex color code (e.g., '#0076B6'), defaults to '#999' if not specified
   */
  GetTypeColor(type: MJUserNotificationTypeEntity): string {
    return type.Color || '#999';
  }

  /** @deprecated Use {@link GetTypeColor}. */
  getTypeColor(type: MJUserNotificationTypeEntity): string {
    return this.GetTypeColor(type);
  }

  /**
   * Gets the auto-expire duration in days for a notification type.
   * Displayed in the metadata row to inform users about automatic read marking.
   * @param type The notification type entity
   * @returns Number of days until auto-expire, or null if not configured
   */
  GetTypeAutoExpireDays(type: MJUserNotificationTypeEntity): number | null {
    return type.AutoExpireDays || null;
  }

  /** @deprecated Use {@link GetTypeAutoExpireDays}. */
  getTypeAutoExpireDays(type: MJUserNotificationTypeEntity): number | null {
    return this.GetTypeAutoExpireDays(type);
  }

  /**
   * Checks if users are allowed to customize preferences for this notification type.
   * When false, the delivery channel checkboxes are disabled and an info message is shown.
   * @param type The notification type entity
   * @returns True if user customization is allowed (default), false otherwise
   */
  GetAllowUserPreference(type: MJUserNotificationTypeEntity): boolean {
    return type.AllowUserPreference !== false;
  }

  /** @deprecated Use {@link GetAllowUserPreference}. */
  getAllowUserPreference(type: MJUserNotificationTypeEntity): boolean {
    return this.GetAllowUserPreference(type);
  }
}
