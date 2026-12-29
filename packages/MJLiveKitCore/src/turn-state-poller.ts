/**
 * @fileoverview Pure-TS RxJS turn-taking state poller for LiveKit rooms. Zero Angular, zero DOM.
 */

import { BehaviorSubject, Observable, Subscription, exhaustMap, from, timer } from 'rxjs';
import type { LiveKitRoomTurnState, LiveKitRoomTurnStateResult } from '@memberjunction/graphql-dataprovider';

/** How often the room's turn-taking state is refreshed by default (1s). */
export const TURN_POLL_DEFAULT_INTERVAL_MS = 1000; // 1s default polling cadence for live floor indicator

/** Fastest allowed poll interval to guard against tight polling loops (250ms). */
export const TURN_POLL_MIN_INTERVAL_MS = 250; // 250ms floor prevents hammering RealtimeBridge GraphQL

/** Fetches a room's turn-taking state (e.g. `GraphQLLiveKitClient.GetRoomTurnState`). */
export type TurnStateFetcher = (roomName: string) => Promise<LiveKitRoomTurnStateResult>;

/**
 * Keeps one room's live turn-taking state fresh by polling sequentially (`exhaustMap`).
 */
export class TurnStatePoller {
  private readonly state$ = new BehaviorSubject<LiveKitRoomTurnState | null>(null);
  private subscription: Subscription | null = null;
  private roomName: string | null = null;
  private readonly error$ = new BehaviorSubject<string | null>(null);
  private readonly intervalMs: number;

  constructor(
    private readonly fetcher: TurnStateFetcher,
    intervalMs: number = TURN_POLL_DEFAULT_INTERVAL_MS,
  ) {
    this.intervalMs = Number.isFinite(intervalMs) ? Math.max(TURN_POLL_MIN_INTERVAL_MS, intervalMs) : TURN_POLL_DEFAULT_INTERVAL_MS;
  }

  public get State$(): Observable<LiveKitRoomTurnState | null> {
    return this.state$.asObservable();
  }

  public get State(): LiveKitRoomTurnState | null {
    return this.state$.value;
  }

  public get Error$(): Observable<string | null> {
    return this.error$.asObservable();
  }

  public get LastError(): string | null {
    return this.error$.value;
  }

  public get IsRunning(): boolean {
    return this.subscription !== null;
  }

  public get RoomName(): string | null {
    return this.roomName;
  }

  public Start(roomName: string): void {
    if (this.subscription && this.roomName === roomName) {
      return;
    }
    this.Stop();
    this.roomName = roomName;
    this.subscription = timer(0, this.intervalMs)
      .pipe(exhaustMap(() => from(this.fetchOnce(roomName))))
      .subscribe(result => this.apply(result));
  }

  public Stop(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.roomName = null;
    this.setError(null);
    if (this.state$.value !== null) {
      this.state$.next(null);
    }
  }

  public Dispose(): void {
    this.Stop();
    this.state$.complete();
    this.error$.complete();
  }

  private async fetchOnce(roomName: string): Promise<LiveKitRoomTurnStateResult> {
    try {
      return await this.fetcher(roomName);
    } catch (err) {
      return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err), State: null };
    }
  }

  private apply(result: LiveKitRoomTurnStateResult): void {
    if (!result.Success) {
      this.setError(result.ErrorMessage ?? 'Could not read the room\'s turn-taking state.');
      return;
    }
    this.setError(null);
    this.state$.next(result.State);
  }

  private setError(message: string | null): void {
    if (this.error$.value !== message) {
      this.error$.next(message);
    }
  }
}
