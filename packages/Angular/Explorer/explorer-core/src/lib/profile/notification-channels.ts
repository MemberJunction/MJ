import type { TransactionGroupBase } from '@memberjunction/core';
import type { MJUserNotificationPreferenceEntity, MJUserNotificationTypeEntity } from '@memberjunction/core-entities';

/**
 * Saves each preference into its transaction group, then submits the group.
 * Each preference must already have its `TransactionGroup` set.
 * Resolves false when a save is refused or the submit fails.
 */
export async function SubmitPreferenceSaves(
    prefs: Array<Pick<MJUserNotificationPreferenceEntity, 'Save'>>,
    group: Pick<TransactionGroupBase, 'Submit'>,
): Promise<boolean> {
    for (const pref of prefs) {
        // Save does async work before it joins the group, so it must finish before Submit runs.
        const queued = await pref.Save();
        if (!queued) return false;
    }
    return group.Submit();
}

/**
 * A delivery channel that the profile dialog shows as one switch for every notification type.
 * `Messaging` is chat app direct messages, labeled "Chat Apps".
 */
export type ProfileNotificationChannelKey = 'InApp' | 'Email' | 'SMS' | 'Messaging' | 'Push';

/** The preference fields that the channel switches read and write. */
export type ChannelPreferenceFlags = Pick<
    MJUserNotificationPreferenceEntity,
    'InAppEnabled' | 'EmailEnabled' | 'SMSEnabled' | 'MessagingEnabled' | 'PushEnabled' | 'Enabled'
>;

/** The notification type defaults that a new preference starts from. */
export type ChannelTypeDefaults = Pick<
    MJUserNotificationTypeEntity,
    'DefaultInApp' | 'DefaultEmail' | 'DefaultSMS' | 'DefaultMessaging' | 'DefaultPush'
>;

/** Gives a new preference the channel defaults of its notification type. */
export function SetPreferenceDefaults(pref: ChannelPreferenceFlags, type: ChannelTypeDefaults): void {
    pref.InAppEnabled = type.DefaultInApp ?? true;
    pref.EmailEnabled = type.DefaultEmail ?? false;
    pref.SMSEnabled = type.DefaultSMS ?? false;
    pref.MessagingEnabled = type.DefaultMessaging ?? false;
    pref.PushEnabled = type.DefaultPush ?? false;
}

/** Turns one channel on or off in a preference, and sets `Enabled` when any channel is on. */
export function ApplyChannelSwitch(pref: ChannelPreferenceFlags, key: ProfileNotificationChannelKey, on: boolean): void {
    switch (key) {
        case 'InApp':
            pref.InAppEnabled = on;
            break;
        case 'Email':
            pref.EmailEnabled = on;
            break;
        case 'SMS':
            pref.SMSEnabled = on;
            break;
        case 'Messaging':
            pref.MessagingEnabled = on;
            break;
        case 'Push':
            pref.PushEnabled = on;
            break;
    }
    pref.Enabled = Boolean(
        pref.InAppEnabled || pref.EmailEnabled || pref.SMSEnabled || pref.MessagingEnabled || pref.PushEnabled
    );
}

/**
 * Whether each channel switch shows as on: a channel is on when any preference has it on.
 * With no preferences, a channel is on when any notification type has it on by default.
 */
export function ComputeChannelStates(
    preferences: ChannelPreferenceFlags[],
    types: ChannelTypeDefaults[],
): Record<ProfileNotificationChannelKey, boolean> {
    if (preferences.length === 0 && types.length > 0) {
        return {
            InApp: types.some(t => t.DefaultInApp ?? true),
            Email: types.some(t => t.DefaultEmail ?? false),
            SMS: types.some(t => t.DefaultSMS ?? false),
            Messaging: types.some(t => t.DefaultMessaging ?? false),
            Push: types.some(t => t.DefaultPush ?? false),
        };
    }
    return {
        InApp: preferences.some(p => p.InAppEnabled),
        Email: preferences.some(p => p.EmailEnabled),
        SMS: preferences.some(p => p.SMSEnabled),
        Messaging: preferences.some(p => p.MessagingEnabled),
        Push: preferences.some(p => p.PushEnabled === true),
    };
}
