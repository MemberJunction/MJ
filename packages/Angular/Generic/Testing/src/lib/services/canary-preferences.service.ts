/**
 * @fileoverview Per-user persistence service for live AI canary panel preferences.
 * Persists strictly through `UserInfoEngine.Instance` (`MJ: User Settings`) — never
 * `localStorage` or `sessionStorage`.
 */

import { Injectable } from '@angular/core';
import { BehaviorSubject, type Observable } from 'rxjs';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  CANARY_PREFS_SETTING_KEY,
  DEFAULT_CANARY_USER_PREFERENCES,
  type CanaryUserPreferences,
} from '../models/canary-stats';

@Injectable({ providedIn: 'root' })
export class CanaryPreferencesService {
  private readonly prefs$ = new BehaviorSubject<CanaryUserPreferences>({ ...DEFAULT_CANARY_USER_PREFERENCES });
  private loaded = false;

  public get Preferences$(): Observable<CanaryUserPreferences> {
    return this.prefs$.asObservable();
  }

  public get Preferences(): CanaryUserPreferences {
    return this.prefs$.value;
  }

  public Load(): CanaryUserPreferences {
    if (this.loaded) {
      return this.prefs$.value;
    }
    try {
      const engine = UserInfoEngine.Instance;
      const existing = engine.UserSettings?.find((s) => s.Setting === CANARY_PREFS_SETTING_KEY);
      if (existing?.Value) {
        const parsed = JSON.parse(existing.Value) as Partial<CanaryUserPreferences>;
        this.prefs$.next({
          DenominatorPolicy:
            parsed.DenominatorPolicy === 'Full Cohort' || parsed.DenominatorPolicy === 'Evaluated Only'
              ? parsed.DenominatorPolicy
              : DEFAULT_CANARY_USER_PREFERENCES.DenominatorPolicy,
          SelectedGoalID: typeof parsed.SelectedGoalID === 'string' ? parsed.SelectedGoalID : null,
          ShowAuditDetails: Boolean(parsed.ShowAuditDetails),
        });
      }
    } catch {
      // Keep factory defaults if UserInfoEngine is not yet hydrated in an isolated host.
    }
    this.loaded = true;
    return this.prefs$.value;
  }

  public Update(patch: Partial<CanaryUserPreferences>): void {
    const next: CanaryUserPreferences = {
      ...this.prefs$.value,
      ...patch,
    };
    this.prefs$.next(next);
    try {
      UserInfoEngine.Instance.SetSettingDebounced(CANARY_PREFS_SETTING_KEY, JSON.stringify(next));
    } catch {
      // Non-fatal in isolated test harnesses without an authenticated UserInfoEngine.
    }
  }

  public Reset(): void {
    this.Update({ ...DEFAULT_CANARY_USER_PREFERENCES });
  }
}
