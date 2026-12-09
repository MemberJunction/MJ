/**
 * @fileoverview Reactive, framework-free state engine for the `Cards` realtime channel.
 *
 * Wraps the pure state reducers in `@memberjunction/ai-core-plus` with RxJS observables so
 * Angular, React Native, or headless hosts can bind directly to active cards, react to state
 * changes, persist snapshots via `Serialize()`, and rehydrate via `Restore()`.
 *
 * @module @memberjunction/realtime-runtime
 */

import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { map } from 'rxjs/operators';
import type { JSONObject } from '@memberjunction/ai';
import {
    ApplyCardLinkVerifications,
    BuildCardsDescriptorSummary,
    ClearUnpinnedRealtimeCards,
    CreateEmptyCardsChannelState,
    DEFAULT_MAX_ACTIVE_CARDS,
    DismissRealtimeCard,
    GetActiveRealtimeCards,
    NormalizeCardsChannelState,
    SetRealtimeCardFeedback,
    SetRealtimeCardPinned,
    UpdateRealtimeCard,
    UpsertRealtimeCard,
    type CardsChannelState,
    type CardsChannelStateOptions,
    type ClearRealtimeCardsResult,
    type RealtimeCard,
    type RealtimeCardFeedback,
    type ShowRealtimeCardInput,
    type UpdateRealtimeCardInput,
    type UpdateRealtimeCardResult,
    type UpsertRealtimeCardResult,
} from '@memberjunction/ai-core-plus';

/** Reactive state container for one `Cards` realtime channel session. */
export class CardsChannelStateEngine {
    private readonly stateSubject: BehaviorSubject<CardsChannelState>;
    private readonly changedSubject = new Subject<CardsChannelState>();
    private readonly options: CardsChannelStateOptions;

    constructor(options: CardsChannelStateOptions = {}) {
        this.options = {
            ...options,
            MaxCards: options.MaxCards ?? DEFAULT_MAX_ACTIVE_CARDS,
        };
        this.stateSubject = new BehaviorSubject<CardsChannelState>(CreateEmptyCardsChannelState());
    }

    /** Current immutable state snapshot. */
    public get State(): CardsChannelState {
        return this.stateSubject.value;
    }

    /** Stream of the full {@link CardsChannelState} (replays current snapshot on subscribe). */
    public get State$(): Observable<CardsChannelState> {
        return this.stateSubject.asObservable();
    }

    /** Ordered active (non-dismissed) cards: pinned first, then newest first. */
    public get ActiveCards(): RealtimeCard[] {
        return GetActiveRealtimeCards(this.stateSubject.value);
    }

    /** Reactive stream of ordered active cards (pinned first, newest first). */
    public get ActiveCards$(): Observable<RealtimeCard[]> {
        return this.stateSubject.pipe(map((s) => GetActiveRealtimeCards(s)));
    }

    /** Emits after every state mutation (does not replay on subscribe). */
    public get Changed$(): Observable<CardsChannelState> {
        return this.changedSubject.asObservable();
    }

    /** Looks up a card by ID (case-insensitive). */
    public GetCard(cardID: string): RealtimeCard | null {
        const key = cardID.trim().toLowerCase();
        return this.stateSubject.value.Cards.find((c) => c.ID.trim().toLowerCase() === key) ?? null;
    }

    /** Creates or dedupe-upserts a card. */
    public ShowCard(input: ShowRealtimeCardInput): UpsertRealtimeCardResult {
        const result = UpsertRealtimeCard(this.stateSubject.value, input, this.options);
        this.commit(result.State);
        return result;
    }

    /** Patches an existing active card by ID, preserving pinned status and feedback. */
    public UpdateCard(cardID: string, patch: UpdateRealtimeCardInput): UpdateRealtimeCardResult {
        const result = UpdateRealtimeCard(this.stateSubject.value, cardID, patch, this.options);
        if (result.Card) {
            this.commit(result.State);
        }
        return result;
    }

    /** Dismisses an active card by ID. */
    public DismissCard(cardID: string): UpdateRealtimeCardResult {
        const result = DismissRealtimeCard(this.stateSubject.value, cardID, this.options);
        if (result.Card) {
            this.commit(result.State);
        }
        return result;
    }

    /** Dismisses all unpinned active cards while preserving user-pinned cards. */
    public ClearCards(): ClearRealtimeCardsResult {
        const result = ClearUnpinnedRealtimeCards(this.stateSubject.value, this.options);
        if (result.ClearedCount > 0) {
            this.commit(result.State);
        }
        return result;
    }

    /** Pins or unpins an active card. */
    public PinCard(cardID: string, pinned: boolean): UpdateRealtimeCardResult {
        const result = SetRealtimeCardPinned(this.stateSubject.value, cardID, pinned);
        if (result.Card) {
            this.commit(result.State);
        }
        return result;
    }

    /** Records user thumbs-up or thumbs-down feedback on an active card. */
    public SetFeedback(cardID: string, feedback: RealtimeCardFeedback, reason?: string): UpdateRealtimeCardResult {
        const result = SetRealtimeCardFeedback(this.stateSubject.value, cardID, feedback, reason);
        if (result.Card) {
            this.commit(result.State);
        }
        return result;
    }

    /**
     * Stamps server-verified status onto matching `(EntityName, RecordID)` links across cards.
     * When `stripUnverified` is `false` (default in UI), unverified links stay visible with
     * `Verified: false` so the UI displays an unverified badge without enabling one-click navigation.
     */
    public ApplyLinkVerifications(verifications: ReadonlyMap<string, boolean>, stripUnverified = false): void {
        const next = ApplyCardLinkVerifications(this.stateSubject.value, verifications, stripUnverified);
        this.commit(next);
    }

    /** Compact JSON snapshot exposed to the realtime model via `GetState()`. */
    public GetDescriptorState(): JSONObject {
        return BuildCardsDescriptorSummary(this.stateSubject.value);
    }

    /** Serializes the full state of record to JSON for `RequestSave(...)`. */
    public Serialize(): string {
        return JSON.stringify(this.stateSubject.value);
    }

    /**
     * Restores a serialized state snapshot tolerantly. Returns `true` when valid state was applied,
     * or `false` (leaving state untouched) on malformed input.
     */
    public Restore(stateJson: string): boolean {
        try {
            const parsed: unknown = JSON.parse(stateJson);
            const normalized = NormalizeCardsChannelState(parsed, this.options.MaxCards);
            if (!normalized) {
                return false;
            }
            this.stateSubject.next(normalized);
            return true;
        } catch {
            return false;
        }
    }

    /** Completes observable streams at channel teardown. */
    public Dispose(): void {
        this.changedSubject.complete();
        this.stateSubject.complete();
    }

    private commit(nextState: CardsChannelState): void {
        this.stateSubject.next(nextState);
        this.changedSubject.next(nextState);
    }
}
