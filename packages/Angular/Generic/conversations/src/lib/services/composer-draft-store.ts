import { LogStatusEx } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';

/**
 * Per-user persistence for in-progress (un-sent) composer drafts, so a message the
 * user was writing survives conversation switches, page refreshes, and devices.
 *
 * Storage: ONE `MJ: User Settings` row via {@link UserInfoEngine} (never
 * localStorage — see the root CLAUDE.md persistence rule), key
 * {@link COMPOSER_DRAFTS_SETTING}, value = a JSON map of
 * `'new' | <conversationId-lowercased>` → the SERIALIZED draft (the composer's
 * `getPlainTextWithJsonMentions()` format, so mention pills round-trip losslessly
 * through the editor's rehydrating `writeValue`).
 *
 * Contracts:
 *  - Writes while typing are debounced (`SetSettingDebounced`); {@link Flush}
 *    persists immediately (blur / conversation switch).
 *  - Sending a message calls {@link ClearDraft}, which DELETES the key from the
 *    map and persists — the map only ever holds live drafts.
 *  - Empty/whitespace drafts are treated as clears; drafts are capped at
 *    {@link MAX_DRAFT_LENGTH}; the map keeps at most {@link MAX_DRAFTS} entries
 *    (least-recently-updated evicted).
 *  - Drafts are served from the in-memory map after the first read. Every write reads
 *    the current setting again and applies only the drafts this instance changed, so
 *    surfaces open in the same tab keep each other's drafts. Between browser tabs the
 *    last write wins.
 *  - A change stays pending until a save confirms it; {@link Flush} writes pending changes.
 */
export class ComposerDraftStore {
    /** The single User Setting key holding all drafts. */
    public static readonly COMPOSER_DRAFTS_SETTING = 'mj.chat.drafts.v1';
    /** Map key for the new-conversation (not-yet-created) composer. */
    public static readonly NEW_CONVERSATION_KEY = 'new';
    /** Most drafts retained; least-recently-updated evicted beyond this. */
    public static readonly MAX_DRAFTS = 20;
    /** Per-draft length cap (chars of serialized text). */
    public static readonly MAX_DRAFT_LENGTH = 16_000;

    private drafts = new Map<string, string>(); // insertion order = LRU order
    private loaded = false;
    /** Drafts changed here and not yet confirmed as saved; null marks a deleted draft. */
    private pendingChanges = new Map<string, string | null>();
    /** The value of the immediate save in flight; null when none runs. */
    private savingValue: string | null = null;

    /** Normalizes a conversation id (null = the new-conversation composer) to its map key. */
    public static KeyFor(conversationId: string | null | undefined): string {
        return conversationId ? conversationId.trim().toLowerCase() : ComposerDraftStore.NEW_CONVERSATION_KEY;
    }

    /** The stored draft for a conversation (or the new-convo composer), if any. */
    public GetDraft(conversationId: string | null | undefined): string | null {
        this.ensureLoaded();
        return this.drafts.get(ComposerDraftStore.KeyFor(conversationId)) ?? null;
    }

    /**
     * Records the current draft (debounced persistence). Empty text clears the
     * entry instead — the map never holds blank drafts.
     */
    public SetDraft(conversationId: string | null | undefined, serializedText: string): void {
        this.ensureLoaded();
        const key = ComposerDraftStore.KeyFor(conversationId);
        const text = (serializedText ?? '').trim().length === 0
            ? ''
            : serializedText.substring(0, ComposerDraftStore.MAX_DRAFT_LENGTH);
        if (text.length === 0) {
            if (!this.drafts.has(key)) {
                return; // nothing stored and nothing to store — no write needed
            }
        } else {
            if (this.drafts.get(key) === text) {
                return; // unchanged — skip the write
            }
        }
        this.recordChange(key, text.length === 0 ? null : text);
        // verboseOnly: this runs on EVERY character typed into the composer, so it is the single
        // largest source of console noise in the app. Still available with verbose logging on.
        LogStatusEx({ message: `[Drafts] SetDraft('${key}'): ${text.length} chars → debounced persist (${this.drafts.size} draft(s))`, verboseOnly: true });
        UserInfoEngine.Instance.SetSettingDebounced(ComposerDraftStore.COMPOSER_DRAFTS_SETTING, this.serialize());
    }

    /** Deletes a conversation's draft (message sent / draft abandoned) and persists immediately. */
    public ClearDraft(conversationId: string | null | undefined): void {
        this.ensureLoaded();
        const key = ComposerDraftStore.KeyFor(conversationId);
        if (this.drafts.has(key)) {
            this.recordChange(key, null);
            this.persistNow();
        }
    }

    /** Persists the pending draft changes immediately (blur / conversation switch / teardown). */
    public Flush(): void {
        if (this.pendingChanges.size === 0) {
            return;
        }
        LogStatusEx({ message: `[Drafts] Flush: persisting ${this.pendingChanges.size} changed draft(s) immediately`, verboseOnly: true });
        this.persistNow();
    }

    /** Notes a change as the most recent one and applies it to the in-memory map. */
    private recordChange(key: string, text: string | null): void {
        this.pendingChanges.delete(key);
        this.pendingChanges.set(key, text);
        this.mergeWithStored();
    }

    /** Rebuilds the in-memory map from the current setting plus the pending changes. */
    private mergeWithStored(): void {
        this.drafts = this.readStored() ?? this.drafts;
        for (const [key, text] of this.pendingChanges) {
            this.drafts.delete(key); // re-insert to refresh LRU position
            if (text !== null) {
                this.drafts.set(key, text);
            }
        }
        this.evictBeyondCap();
    }

    /**
     * Saves now. The same value also replaces the one queued in UserInfoEngine, so an older
     * queued value cannot land after this save.
     */
    private persistNow(): void {
        this.mergeWithStored();
        const value = this.serialize();
        if (value === this.savingValue) {
            return;
        }
        this.savingValue = value;
        const changes = new Map(this.pendingChanges);
        UserInfoEngine.Instance.SetSettingDebounced(ComposerDraftStore.COMPOSER_DRAFTS_SETTING, value);
        void UserInfoEngine.Instance.SetSetting(ComposerDraftStore.COMPOSER_DRAFTS_SETTING, value)
            .then((ok) => {
                if (ok) {
                    this.confirmSaved(changes);
                } else {
                    console.warn('[Drafts] SetSetting reported failure');
                }
            })
            .catch((e) => console.warn('[Drafts] SetSetting threw', e))
            .finally(() => {
                if (this.savingValue === value) {
                    this.savingValue = null;
                }
            });
    }

    /** Drops the saved changes from the pending set, except drafts edited again since. */
    private confirmSaved(changes: ReadonlyMap<string, string | null>): void {
        for (const [key, text] of changes) {
            if (this.pendingChanges.get(key) === text) {
                this.pendingChanges.delete(key);
            }
        }
    }

    private ensureLoaded(): void {
        if (this.loaded) {
            return;
        }
        this.loaded = true;
        this.drafts = this.readStored() ?? this.drafts;
    }

    /** The drafts in the current setting (a queued value included); null when it is unset or unreadable. */
    private readStored(): Map<string, string> | null {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(ComposerDraftStore.COMPOSER_DRAFTS_SETTING);
            if (!raw) {
                return null;
            }
            const parsed = JSON.parse(raw) as Record<string, string>;
            return new Map(Object.entries(parsed).filter(([, value]) => typeof value === 'string' && value.trim().length > 0));
        } catch {
            return null; // corrupt payload — the next write repairs the row
        }
    }

    private evictBeyondCap(): void {
        while (this.drafts.size > ComposerDraftStore.MAX_DRAFTS) {
            const oldest = this.drafts.keys().next().value as string | undefined;
            if (oldest === undefined) {
                break;
            }
            this.drafts.delete(oldest);
            this.pendingChanges.delete(oldest);
        }
    }

    private serialize(): string {
        return JSON.stringify(Object.fromEntries(this.drafts));
    }
}
