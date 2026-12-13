/**
 * Trimming `TelemetryManager`'s event list in place.
 *
 * `trimIfNeeded()` runs on every recorded event, and on a busy server the list sits at its
 * `maxEvents` cap. It used to replace the list with `slice(-maxEvents)` / `filter(...)` on each
 * event, which copied up to 10,000 references per event. It now edits the same array: these cases
 * pin both the retention rules (which events survive) and the in-place behaviour (no new array).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TelemetryManager, TelemetryEvent, TelemetryInsight } from '../generic/telemetryManager';

type AutoTrim = { enabled: boolean; maxEvents?: number; maxInsights?: number; maxAgeMs?: number };

/** The private surface these tests drive; `trimIfNeeded` is only reachable this way. */
type TelemetryInternals = {
    _events: TelemetryEvent[];
    _insights: TelemetryInsight[];
    _lastDeepTrimAt: number;
    _settings: { autoTrim: AutoTrim };
    getTimestamp(): number;
    trimIfNeeded(): void;
};

function internals(tm: TelemetryManager): TelemetryInternals {
    return tm as unknown as TelemetryInternals;
}

function event(id: string, startTime: number): TelemetryEvent {
    return {
        id,
        category: 'RunView',
        operation: 'op',
        fingerprint: `fp-${id}`,
        startTime,
        params: {} as TelemetryEvent['params'],
    } as TelemetryEvent;
}

function insight(id: string): TelemetryInsight {
    return {
        id,
        severity: 'warning',
        analyzerName: 'test',
        category: 'test',
        title: `insight ${id}`,
        message: 'm',
        suggestion: 's',
        relatedEventIds: [],
        timestamp: 0,
    };
}

const ids = (events: { id: string }[]): string[] => events.map(e => e.id);

describe('TelemetryManager — in-place event trimming', () => {
    let i: TelemetryInternals;
    let now: number;
    let autoTrimRef: AutoTrim;
    let savedAutoTrim: AutoTrim;

    beforeEach(() => {
        const tm = TelemetryManager.Instance;
        tm.Reset();
        tm.SetEnabled(true);
        i = internals(tm);
        // `Reset()` shallow-copies the default settings, so `autoTrim` is the shared default
        // object: snapshot it and restore it in place so no case leaks into the next.
        autoTrimRef = i._settings.autoTrim;
        savedAutoTrim = { ...autoTrimRef };
        now = i.getTimestamp();
        i._settings.autoTrim.enabled = true;
        // Keep the throttled sweep closed unless a case opens it.
        i._lastDeepTrimAt = now;
    });

    afterEach(() => {
        for (const key of Object.keys(autoTrimRef) as (keyof AutoTrim)[]) {
            delete (autoTrimRef as Partial<AutoTrim>)[key];
        }
        Object.assign(autoTrimRef, savedAutoTrim);
        i._settings.autoTrim = autoTrimRef;
    });

    describe('count cap (maxEvents)', () => {
        it('drops the oldest event when one over the cap, keeping the same array', () => {
            i._settings.autoTrim.maxEvents = 3;
            delete i._settings.autoTrim.maxAgeMs;
            const list = [event('a', now), event('b', now), event('c', now), event('d', now)];
            i._events = list;

            i.trimIfNeeded();

            expect(ids(i._events)).toEqual(['b', 'c', 'd']);
            expect(i._events).toBe(list);
        });

        it('drops a larger excess in one pass, oldest first (a cap lowered at runtime)', () => {
            i._settings.autoTrim.maxEvents = 2;
            delete i._settings.autoTrim.maxAgeMs;
            const list = ['a', 'b', 'c', 'd', 'e'].map(id => event(id, now));
            i._events = list;

            i.trimIfNeeded();

            expect(ids(i._events)).toEqual(['d', 'e']);
            expect(i._events).toBe(list);
        });

        it('leaves a list at or under the cap alone', () => {
            i._settings.autoTrim.maxEvents = 3;
            delete i._settings.autoTrim.maxAgeMs;
            i._events = [event('a', now), event('b', now), event('c', now)];

            i.trimIfNeeded();

            expect(ids(i._events)).toEqual(['a', 'b', 'c']);
        });

        it('stays at the cap across many recorded events', () => {
            i._settings.autoTrim.maxEvents = 50;
            delete i._settings.autoTrim.maxAgeMs;
            const list: TelemetryEvent[] = [];
            i._events = list;

            for (let n = 0; n < 500; n++) {
                i._events.push(event(String(n), now));
                i.trimIfNeeded();
                expect(i._events.length).toBeLessThanOrEqual(50);
            }

            expect(i._events).toBe(list);
            expect(i._events[0].id).toBe('450');
            expect(i._events[49].id).toBe('499');
        });
    });

    describe('age limit (maxAgeMs)', () => {
        it('drops the stale run at the head on every call', () => {
            i._settings.autoTrim.maxAgeMs = 1000;
            delete i._settings.autoTrim.maxEvents;
            const list = [event('old1', now - 5000), event('old2', now - 2000), event('fresh', now)];
            i._events = list;

            i.trimIfNeeded();

            expect(ids(i._events)).toEqual(['fresh']);
            expect(i._events).toBe(list);
        });

        it('keeps a stale event behind a fresh head until the throttled sweep runs', () => {
            // Events are appended when they END, so a long-running event can have an older
            // startTime than the one in front of it.
            i._settings.autoTrim.maxAgeMs = 1000;
            delete i._settings.autoTrim.maxEvents;
            i._events = [event('fresh1', now), event('stale', now - 5000), event('fresh2', now)];

            i.trimIfNeeded(); // sweep throttle closed
            expect(ids(i._events)).toEqual(['fresh1', 'stale', 'fresh2']);

            i._lastDeepTrimAt = now - 120_000; // open the sweep
            i.trimIfNeeded();
            expect(ids(i._events)).toEqual(['fresh1', 'fresh2']);
        });

        it('compacts in place, keeping the order of the survivors', () => {
            i._settings.autoTrim.maxAgeMs = 1000;
            delete i._settings.autoTrim.maxEvents;
            const list = [
                event('a', now), event('x', now - 9000), event('b', now),
                event('y', now - 9000), event('c', now),
            ];
            i._events = list;
            i._lastDeepTrimAt = now - 120_000;

            i.trimIfNeeded();

            expect(ids(i._events)).toEqual(['a', 'b', 'c']);
            expect(i._events).toBe(list);
        });

        it('keeps every event when no age limit is configured', () => {
            delete i._settings.autoTrim.maxAgeMs;
            delete i._settings.autoTrim.maxEvents;
            i._events = [event('ancient', now - 10_000_000), event('fresh', now)];
            i._lastDeepTrimAt = now - 120_000;

            i.trimIfNeeded();

            expect(ids(i._events)).toEqual(['ancient', 'fresh']);
        });
    });

    it('caps insights in place, keeping the most recent', () => {
        i._settings.autoTrim.maxInsights = 2;
        const list = [insight('a'), insight('b'), insight('c')];
        i._insights = list;

        i.trimIfNeeded();

        expect(ids(i._insights)).toEqual(['b', 'c']);
        expect(i._insights).toBe(list);
    });

    it('trims nothing when auto-trim is disabled', () => {
        i._settings.autoTrim.enabled = false;
        i._settings.autoTrim.maxEvents = 1;
        i._settings.autoTrim.maxAgeMs = 1000;
        i._events = [event('stale', now - 5000), event('a', now), event('b', now)];

        i.trimIfNeeded();

        expect(ids(i._events)).toEqual(['stale', 'a', 'b']);
    });

    it('GetEvents returns a copy, so trimming in place never changes a list a caller holds', () => {
        i._settings.autoTrim.maxEvents = 2;
        delete i._settings.autoTrim.maxAgeMs;
        i._events = [event('a', now), event('b', now)];
        const snapshot = TelemetryManager.Instance.GetEvents();

        i._events.push(event('c', now));
        i.trimIfNeeded();

        expect(ids(snapshot)).toEqual(['a', 'b']);
        expect(ids(i._events)).toEqual(['b', 'c']);
    });
});
