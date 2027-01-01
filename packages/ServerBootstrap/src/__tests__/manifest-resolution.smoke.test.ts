/**
 * manifest-resolution.smoke.test.ts — proves the committed class-registration manifest is
 * ALIVE, not just present.
 *
 * The generated manifest (src/generated/mj-class-registrations.ts) exists to defeat
 * tree-shaking: it imports every @RegisterClass-decorated class by name so the decorators
 * actually run in a bundled app. Two failure modes escape the type-checker:
 *   1. STALENESS — a package adds a @RegisterClass class and the committed manifest doesn't
 *      list it (hand-patched in commit 4e00e67fd; caught structurally by the CI freshness
 *      gate in test.yml that regenerates and diffs). This test can't see what's missing,
 *      but…
 *   2. DEAD REGISTRATIONS — an entry that imports fine yet never lands in the ClassFactory
 *      registry (decorator removed/renamed, module evaluated without side effects). That is
 *      what THIS test catches: importing the REAL manifest must leave every entry resolvable
 *      in the live ClassFactory registry.
 *
 * Unlike the unit tests in server-bootstrap.test.ts (which mock the manifest), this file
 * imports the real generated module — it is deliberately heavy (evaluates the full server
 * dependency tree) and is the closest unit-tier analog to the integration tier's
 * class-resolution bundle (CR1–CR5), which covers the DB-driven half of the same seam.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { MJGlobal } from '@memberjunction/global';
import { BaseEntity } from '@memberjunction/core';
import { BaseCommunicationProvider, ProcessedMessage } from '@memberjunction/communication-types';
import { ElevenLabsRealtime } from '@memberjunction/ai-elevenlabs';
import { GeminiRealtime } from '@memberjunction/ai-gemini';
import { InworldRealtime } from '@memberjunction/ai-inworld';
import { AssemblyAIRealtime } from '@memberjunction/ai-assemblyai';
import { HuggingFaceRealtime } from '@memberjunction/ai-huggingface';
import { CLASS_REGISTRATIONS } from '../generated/mj-class-registrations';

describe('class-registration manifest (real generated module)', () => {
    it('is non-trivial and every entry is a constructor', () => {
        // ServerBootstrap's tree spans 100+ packages; a manifest that shrank to a handful
        // means generation ran against a broken/partial build.
        expect(CLASS_REGISTRATIONS.length).toBeGreaterThan(200);
        for (const cls of CLASS_REGISTRATIONS) {
            expect(typeof cls, `manifest entry ${String(cls)} is not a class/constructor`).toBe('function');
        }
    });

    it('every manifest entry actually landed in the ClassFactory registry', () => {
        const factory = MJGlobal.Instance.ClassFactory;
        // A @RegisterClass(Base, key) registration anchors at its declared BASE class, which
        // may be any ancestor of the registered class — so for each manifest entry, walk its
        // prototype chain and accept a registration whose SubClass is the entry at ANY anchor.
        const isRegistered = (cls: unknown): boolean => {
            let anchor = cls as (new (...args: never[]) => unknown) | null;
            while (typeof anchor === 'function' && anchor.name) {
                if (factory.GetAllRegistrations(anchor).some(r => r.SubClass === cls)) {
                    return true;
                }
                anchor = Object.getPrototypeOf(anchor) as (new (...args: never[]) => unknown) | null;
            }
            // A handful of registrations anchor at Object itself (e.g. the Encryption
            // actions' @RegisterClass(Object, ...)), which a constructor-prototype walk
            // never visits — check that anchor explicitly.
            return factory.GetAllRegistrations(Object).some(r => r.SubClass === cls);
        };
        const missing = CLASS_REGISTRATIONS.filter(cls => !isRegistered(cls)).map(
            cls => (cls as { name?: string }).name ?? String(cls)
        );
        expect(
            missing,
            `Manifest entries with NO live ClassFactory registration (decorator lost?): ${missing.join(', ')}`
        ).toEqual([]);
    });

    it('SupportsDynamicToolSet is true for Gemini and falsy for static/fixed-tool drivers', () => {
        expect(GeminiRealtime.SupportsDynamicToolSet).toBe(true);
        expect(ElevenLabsRealtime.SupportsDynamicToolSet).toBeFalsy();
        expect(InworldRealtime.SupportsDynamicToolSet).toBeFalsy();
        expect(AssemblyAIRealtime.SupportsDynamicToolSet).toBeFalsy();
        expect(HuggingFaceRealtime.SupportsDynamicToolSet).toBeFalsy();
    });

    it('does not include test/spec/mock files or test-suite classes (e.g. GraphTestListEntity)', () => {
        const classNames = CLASS_REGISTRATIONS.map(cls => (cls as { name?: string }).name ?? '');
        expect(classNames).not.toContain('GraphTestListEntity');

        const manifestSource = fs.readFileSync(
            path.resolve(__dirname, '../generated/mj-class-registrations.ts'),
            'utf-8'
        );
        expect(manifestSource).not.toContain('GraphTestListEntity');
        expect(manifestSource).not.toContain('@memberjunction/integration-test-suite');
        expect(manifestSource).not.toMatch(/__tests__|__mocks__|\.(?:test|spec)\b/);
    });

    it('registers ExpoPushProvider (Expo Push) and MJUserPushDeviceEntityServer and dispatches via fetch boundary', async () => {
        const provider = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationProvider>(
            BaseCommunicationProvider,
            'Expo Push'
        );
        expect(provider).toBeTruthy();
        expect(provider?.constructor.name).toBe('ExpoPushProvider');

        const pushDeviceRegistration = MJGlobal.Instance.ClassFactory.GetRegistration(
            BaseEntity,
            'MJ: User Push Devices'
        );
        expect(pushDeviceRegistration).toBeTruthy();
        expect(pushDeviceRegistration?.SubClass?.name).toBe('MJUserPushDeviceEntityServer');

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: true,
            status: 200,
            statusText: 'OK',
            json: async () => ({ data: { status: 'ok', id: 'ticket-smoke-1' } }),
            text: async () => '',
        } as unknown as Response);

        try {
            const message = new ProcessedMessage();
            message.To = 'ExponentPushToken[smoke-test-token]';
            message.Subject = 'Smoke Title';
            message.Body = 'Smoke Body';
            message.ProcessedSubject = 'Smoke Title';
            message.ProcessedBody = 'Smoke Body';
            message.ContextData = { pushData: { notificationType: 'Agent Completion' } };

            const result = await provider!.SendSingleMessage(message);
            expect(result.Success).toBe(true);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            const [, init] = fetchSpy.mock.calls[0];
            expect(JSON.parse(String(init?.body))).toEqual({
                to: 'ExponentPushToken[smoke-test-token]',
                title: 'Smoke Title',
                body: 'Smoke Body',
                data: { notificationType: 'Agent Completion' },
            });
        } finally {
            fetchSpy.mockRestore();
        }
    });
});

