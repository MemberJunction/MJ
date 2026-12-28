/**
 * @fileoverview Per-user persistence service for live AI canary panel preferences.
 * Persists strictly through `UserInfoEngine.Instance` (`MJ: User Settings`) under
 * `mj.testing.workbench.filters.v1` (aligned with `PARITY_AUDIT.md` §5) — never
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

interface PersistedWorkbenchFilters {
  canary?: {
    selectedCanaryId?: string | null;
    denominatorMode?: CanaryUserPreferences['DenominatorPolicy'];
    selectedGoalId?: string | null;
    showAuditDetails?: boolean;
  };
  [key: string]: unknown;
}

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

  public get IsLoaded(): boolean {
    return this.loaded;
  }

  public Load(): CanaryUserPreferences {
    if (this.loaded) {
      return this.prefs$.value;
    }
    try {
      const engine = UserInfoEngine.Instance;
      const engineReady = typeof engine.Loaded === 'boolean' ? engine.Loaded : Array.isArray(engine.UserSettings);
      if (!engineReady) {
        return this.prefs$.value;
      }
      const raw = engine.GetSetting(CANARY_PREFS_SETTING_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedWorkbenchFilters & Partial<CanaryUserPreferences>;
        const canary = parsed.canary;
        const mode = canary?.denominatorMode ?? parsed.DenominatorPolicy;
        const selectedGoalId =
          typeof canary?.selectedGoalId === 'string'
            ? canary.selectedGoalId
            : typeof parsed.SelectedGoalID === 'string'
              ? parsed.SelectedGoalID
              : null;
        const showAudit = canary?.showAuditDetails ?? parsed.ShowAuditDetails;
        this.prefs$.next({
          DenominatorPolicy:
            mode === 'Full Cohort' || mode === 'Evaluated Only'
              ? mode
              : DEFAULT_CANARY_USER_PREFERENCES.DenominatorPolicy,
          SelectedGoalID: selectedGoalId,
          ShowAuditDetails: Boolean(showAudit),
        });
      }
      this.loaded = true;
    } catch {
      // Do NOT latch loaded=true on error or unconfigured engine; retry on next Load().
    }
    return this.prefs$.value;
  }

  public Update(patch: Partial<CanaryUserPreferences>): void {
    const next: CanaryUserPreferences = {
      ...this.prefs$.value,
      ...patch,
    };
    this.prefs$.next(next);
    try {
      const engine = UserInfoEngine.Instance;
      let existingObj: PersistedWorkbenchFilters = {};
      const existingRaw = engine.GetSetting(CANARY_PREFS_SETTING_KEY);
      if (existingRaw) {
        try {
          const parsed = JSON.parse(existingRaw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            existingObj = parsed as PersistedWorkbenchFilters;
          }
        } catch {
          existingObj = {};
        }
      }
      const merged: PersistedWorkbenchFilters = {
        ...existingObj,
        canary: {
          ...(existingObj.canary ?? {}),
          denominatorMode: next.DenominatorPolicy,
          selectedGoalId: next.SelectedGoalID,
          showAuditDetails: next.ShowAuditDetails,
        },
      };
      engine.SetSettingDebounced(CANARY_PREFS_SETTING_KEY, JSON.stringify(merged));
    } catch {
      // Non-fatal in isolated test harnesses without an authenticated UserInfoEngine.
    }
  }

  public Reset(): void {
    this.Update({ ...DEFAULT_CANARY_USER_PREFERENCES });
  }
}
