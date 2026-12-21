import { describe, it, expect } from 'vitest';
import {
    ApplyChannelSwitch,
    ChannelPreferenceFlags,
    ChannelTypeDefaults,
    ComputeChannelStates,
    SetPreferenceDefaults,
    SubmitPreferenceSaves,
} from './notification-channels';

function preference(flags: Partial<ChannelPreferenceFlags> = {}): ChannelPreferenceFlags {
    return { InAppEnabled: false, EmailEnabled: false, SMSEnabled: false, MessagingEnabled: false, PushEnabled: false, Enabled: false, ...flags };
}

function notificationType(defaults: Partial<ChannelTypeDefaults> = {}): ChannelTypeDefaults {
    return { DefaultInApp: false, DefaultEmail: false, DefaultSMS: false, DefaultMessaging: false, DefaultPush: false, ...defaults };
}

describe('saving a channel switch', () => {
    /** A preference whose Save joins the group only after async work, as BaseEntity.Save does. */
    function queuingPreference(queued: string[], name: string, saves = true) {
        return {
            Save: async (): Promise<boolean> => {
                await Promise.resolve();
                await Promise.resolve();
                if (saves) queued.push(name);
                return saves;
            },
        };
    }

    it('submits the group only after every preference has joined it', async () => {
        const queued: string[] = [];
        let queuedAtSubmit = -1;
        const group = { Submit: async (): Promise<boolean> => { queuedAtSubmit = queued.length; return true; } };
        const prefs = ['a', 'b', 'c'].map(n => queuingPreference(queued, n));

        expect(await SubmitPreferenceSaves(prefs, group)).toBe(true);
        expect(queuedAtSubmit).toBe(3);
    });

    it('does not submit when a preference refuses to save', async () => {
        const queued: string[] = [];
        let submitted = false;
        const group = { Submit: async (): Promise<boolean> => { submitted = true; return true; } };
        const prefs = [queuingPreference(queued, 'a'), queuingPreference(queued, 'b', false)];

        expect(await SubmitPreferenceSaves(prefs, group)).toBe(false);
        expect(submitted).toBe(false);
    });
});

describe('the Chat Apps switch in the profile dialog', () => {
    it('turns on chat app messages in a preference, not SMS', () => {
        const pref = preference();
        ApplyChannelSwitch(pref, 'Messaging', true);
        expect(pref.MessagingEnabled).toBe(true);
        expect(pref.SMSEnabled).toBe(false);
        expect(pref.Enabled).toBe(true);
    });

    it('keeps a preference enabled when only chat app messages stay on', () => {
        const pref = preference({ InAppEnabled: true, MessagingEnabled: true, Enabled: true });
        ApplyChannelSwitch(pref, 'InApp', false);
        expect(pref.Enabled).toBe(true);
    });

    it('starts a new preference from the type default for chat app messages', () => {
        const pref = preference();
        SetPreferenceDefaults(pref, notificationType({ DefaultMessaging: true }));
        expect(pref.MessagingEnabled).toBe(true);
    });

    it('shows Chat Apps as on when a preference has chat app messages on', () => {
        const states = ComputeChannelStates([preference({ MessagingEnabled: true, Enabled: true })], [notificationType()]);
        expect(states.Messaging).toBe(true);
    });

    it('shows Chat Apps from the type defaults when there is no preference', () => {
        expect(ComputeChannelStates([], [notificationType({ DefaultMessaging: true })]).Messaging).toBe(true);
        expect(ComputeChannelStates([], [notificationType()]).Messaging).toBe(false);
    });

    it('handles the Push channel switch, defaults, and state computation', () => {
        const pref = preference();
        ApplyChannelSwitch(pref, 'Push', true);
        expect(pref.PushEnabled).toBe(true);
        expect(pref.Enabled).toBe(true);

        const defaultPref = preference();
        SetPreferenceDefaults(defaultPref, notificationType({ DefaultPush: true }));
        expect(defaultPref.PushEnabled).toBe(true);

        expect(ComputeChannelStates([preference({ PushEnabled: true, Enabled: true })], [notificationType()]).Push).toBe(true);
        expect(ComputeChannelStates([], [notificationType({ DefaultPush: true })]).Push).toBe(true);
        expect(ComputeChannelStates([], [notificationType()]).Push).toBe(false);
    });
});
