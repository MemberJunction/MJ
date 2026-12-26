/**
 * @fileoverview Tests for {@link AppLockGate} and {@link LockAwareModal} verifying F-6 / F-2:
 * 1. Locking and unlocking keeps children (including active Notetaker sessions) mounted underneath
 *    an opaque full-screen overlay instead of unmounting the stack and calling `presenter.Dispose()`.
 * 2. Every app modal (NotetakerSummarySheet, AgentPicker, AttachmentPicker, etc.) yields while
 *    `locked` and `authenticating` (`Modal.visible === false`) and restores on `unlocked`.
 * 3. Static source guard guarantees no runtime file in `src/` or `app/` bypasses
 *    {@link LockAwareModal} with a raw React Native `Modal`.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, Fragment, isValidElement, useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => {
    type ComponentRecord = {
        type: unknown;
        slots: unknown[];
        effects: Array<{ deps: readonly unknown[] | undefined; cleanup?: () => void }>;
    };
    return {
        records: new Map<string, ComponentRecord>(),
        seenPaths: new Set<string>(),
        currentRecord: null as ComponentRecord | null,
        cursor: 0,
        pendingEffects: [] as Array<() => void>,
        contextValues: new Map<unknown, unknown[]>(),
        reset() {
            for (const rec of this.records.values()) {
                for (const eff of rec.effects) {
                    eff?.cleanup?.();
                }
            }
            this.records.clear();
            this.seenPaths.clear();
            this.currentRecord = null;
            this.cursor = 0;
            this.pendingEffects = [];
            this.contextValues.clear();
        },
    };
});

function depsEqual(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
    if (!prev || !next || prev.length !== next.length) return false;
    for (let i = 0; i < prev.length; i += 1) {
        if (!Object.is(prev[i], next[i])) return false;
    }
    return true;
}

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return {
        ...actual,
        createContext<T>(defaultValue: T) {
            const ctx: {
                _defaultValue: T;
                Provider: { $$typeof: symbol; _context: unknown };
            } = {
                _defaultValue: defaultValue,
                Provider: {
                    $$typeof: Symbol.for('mock.context.provider'),
                    _context: null,
                },
            };
            ctx.Provider._context = ctx;
            return ctx as unknown as ReturnType<typeof actual.createContext<T>>;
        },
        useContext<T>(ctx: { _defaultValue?: T }) {
            const stack = runtime.contextValues.get(ctx);
            if (stack && stack.length > 0) {
                return stack[stack.length - 1] as T;
            }
            return ctx._defaultValue as T;
        },
        useState<T>(initial: T | (() => T)) {
            const rec = runtime.currentRecord!;
            const idx = runtime.cursor++;
            if (!(idx in rec.slots)) {
                rec.slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
            }
            const setState = (next: T | ((prev: T) => T)) => {
                const prev = rec.slots[idx] as T;
                rec.slots[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
            };
            return [rec.slots[idx] as T, setState] as const;
        },
        useRef<T>(initial: T) {
            const rec = runtime.currentRecord!;
            const idx = runtime.cursor++;
            if (!(idx in rec.slots)) {
                rec.slots[idx] = { current: initial };
            }
            return rec.slots[idx] as { current: T };
        },
        useMemo<T>(factory: () => T, deps: readonly unknown[]) {
            const rec = runtime.currentRecord!;
            const idx = runtime.cursor++;
            const existing = rec.slots[idx] as { deps: readonly unknown[]; value: T } | undefined;
            if (!existing || !depsEqual(existing.deps, deps)) {
                const value = factory();
                rec.slots[idx] = { deps, value };
                return value;
            }
            return existing.value;
        },
        useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
            const rec = runtime.currentRecord!;
            const idx = runtime.cursor++;
            const existing = rec.effects[idx];
            if (!existing || !deps || !depsEqual(existing.deps, deps)) {
                runtime.pendingEffects.push(() => {
                    existing?.cleanup?.();
                    const cleanup = effect();
                    rec.effects[idx] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
                });
            }
        },
    };
});

const appLockMock = vi.hoisted(() => ({
    state: 'unlocked' as 'unlocked' | 'locked' | 'authenticating',
    unlock: vi.fn(async () => {}),
}));

const backHandlerMock = vi.hoisted(() => ({
    listeners: new Set<() => boolean>(),
    addEventListener: vi.fn((_event: string, listener: () => boolean) => {
        backHandlerMock.listeners.add(listener);
        return {
            remove: () => {
                backHandlerMock.listeners.delete(listener);
            },
        };
    }),
}));

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    BackHandler: { addEventListener: backHandlerMock.addEventListener },
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    StyleSheet: {
        create: <T,>(styles: T): T => styles,
        hairlineWidth: 0.5,
        absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
    },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    Platform: { OS: 'ios' },
}));

vi.mock('@/auth/useAppLock', () => ({
    UseAppLock: () => ({ State: appLockMock.state, Unlock: appLockMock.unlock }),
    useAppLock: () => ({ State: appLockMock.state, Unlock: appLockMock.unlock }),
}));

vi.mock('@/hooks/useAgents', () => ({
    useAgents: () => ({
        agents: [{ id: 'a-1', name: 'Sage', description: 'General assistant', initial: 'S', color: '#4A6CF7' }],
        loading: false,
    }),
}));

vi.mock('@/data/services/attachments', () => ({
    CapturePhoto: vi.fn(async () => null),
    PickDocument: vi.fn(async () => null),
    PickImageFromLibrary: vi.fn(async () => null),
}));

vi.mock('@/components/Icon', async () => {
    const { createElement: h } = await import('react');
    return { Icons: new Proxy({}, { get: (_target, name) => () => h('Icon', { name: String(name) }) }) };
});

import { AppLockGate } from '@/auth/AppLockGate';
import { AgentPicker } from '@/components/AgentPicker';
import { AttachmentPicker } from '@/components/AttachmentPicker';
import { CreateMobileNotetakerController } from '@/notetaker/mobile-notetaker-runtime';
import {
    DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
    NotetakerSessionPresenter,
    type NotetakerUISnapshot,
} from '@/notetaker/notetaker-session-state';
import { NotetakerSummarySheet } from '@/notetaker/NotetakerSummarySheet';

type HostNode = { type: string; props: Record<string, unknown>; children: RenderOutput };
type RenderOutput = string | number | HostNode | RenderOutput[] | null;

function renderWithLifecycle(node: unknown, path = 'root'): RenderOutput {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) {
        return node.map((child, i) => renderWithLifecycle(child, `${path}.${i}`));
    }
    if (!isValidElement(node)) return null;
    const el = node as { type: unknown; props: Record<string, unknown> };

    if (el.type === Fragment) {
        return renderWithLifecycle(el.props.children, `${path}.frag`);
    }

    if (
        typeof el.type === 'object' &&
        el.type !== null &&
        (el.type as { $$typeof?: symbol }).$$typeof === Symbol.for('mock.context.provider')
    ) {
        const ctx = (el.type as { _context: unknown })._context;
        const stack = runtime.contextValues.get(ctx) ?? [];
        stack.push(el.props.value);
        runtime.contextValues.set(ctx, stack);
        try {
            return renderWithLifecycle(el.props.children, `${path}.prov`);
        } finally {
            stack.pop();
        }
    }

    if (typeof el.type === 'function') {
        let rec = runtime.records.get(path);
        if (!rec || rec.type !== el.type) {
            if (rec) {
                for (const eff of rec.effects) {
                    eff?.cleanup?.();
                }
            }
            rec = { type: el.type, slots: [], effects: [] };
            runtime.records.set(path, rec);
        }
        runtime.seenPaths.add(path);
        const prevRecord = runtime.currentRecord;
        const prevCursor = runtime.cursor;
        runtime.currentRecord = rec;
        runtime.cursor = 0;
        let rendered: unknown;
        try {
            rendered = (el.type as (p: Record<string, unknown>) => unknown)(el.props);
        } finally {
            runtime.currentRecord = prevRecord;
            runtime.cursor = prevCursor;
        }
        return renderWithLifecycle(rendered, `${path}.c`);
    }

    return {
        type: el.type as string,
        props: el.props,
        children: renderWithLifecycle(el.props.children, `${path}.${String(el.type)}`),
    };
}

function commitRender(element: unknown): RenderOutput {
    runtime.seenPaths.clear();
    const tree = renderWithLifecycle(element);
    for (const [path, rec] of [...runtime.records.entries()]) {
        if (!runtime.seenPaths.has(path)) {
            for (const eff of rec.effects) {
                eff?.cleanup?.();
            }
            runtime.records.delete(path);
        }
    }
    const effects = runtime.pendingEffects.splice(0);
    for (const run of effects) {
        run();
    }
    return tree;
}

function collectHosts(node: RenderOutput): HostNode[] {
    if (node == null || typeof node === 'string' || typeof node === 'number') return [];
    if (Array.isArray(node)) return node.flatMap(collectHosts);
    return [node, ...collectHosts(node.children)];
}

function listRuntimeTsFiles(dir: string, acc: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        if (entry === '__tests__' || entry === 'node_modules') continue;
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            listRuntimeTsFiles(full, acc);
        } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
            acc.push(full);
        }
    }
    return acc;
}

describe('AppLockGate preserves mounted session state and hides all native Modals across lock -> unlock', () => {
    beforeEach(() => {
        runtime.reset();
        appLockMock.state = 'unlocked';
        appLockMock.unlock.mockClear();
        backHandlerMock.listeners.clear();
        backHandlerMock.addEventListener.mockClear();
    });

    afterEach(() => {
        runtime.reset();
    });

    it('keeps Notetaker presenter mounted without Dispose, hides summary Modal while locked/authenticating, and restores it on unlock', async () => {
        let mountCount = 0;
        let unmountCount = 0;
        const presenterBox: { current: NotetakerSessionPresenter | null } = { current: null };
        const snapshotBox: { current: NotetakerUISnapshot | null } = { current: null };

        function NotetakerSessionProbe() {
            const presenterRef = useRef<NotetakerSessionPresenter | null>(null);
            const [snapshot, setSnapshot] = useState<NotetakerUISnapshot | null>(null);

            useEffect(() => {
                mountCount += 1;
                const controller = CreateMobileNotetakerController();
                const presenter = new NotetakerSessionPresenter({
                    Controller: controller,
                    OnListener: (next) => {
                        snapshotBox.current = next;
                        setSnapshot(next);
                    },
                    CreateSessionId: () => 'lock-test-session',
                });
                presenterRef.current = presenter;
                presenterBox.current = presenter;
                snapshotBox.current = presenter.GetSnapshot();
                setSnapshot(snapshotBox.current);
                return () => {
                    unmountCount += 1;
                    void presenter.Dispose();
                };
            }, []);

            const effective = snapshot ?? snapshotBox.current;
            return createElement(
                'ProbeRoot',
                { entryCount: effective?.Entries.length ?? 0 },
                effective
                    ? createElement(NotetakerSummarySheet, {
                          Visible: effective.SummaryVisible,
                          Summary: effective.Summary,
                          CopyFeedback: effective.CopyFeedback,
                          SaveFeedback: effective.SaveFeedback,
                          SaveError: effective.SaveError,
                          DraftActionItem: '',
                          OnChangeDraftActionItem: () => {},
                          OnAddActionItem: () => {},
                          OnToggleActionItem: () => {},
                          OnCopySummary: () => {},
                          OnSaveToConversation: () => {},
                          OnDismiss: () => {},
                      })
                    : null,
            );
        }

        const appTree = () => createElement(AppLockGate, null, createElement(NotetakerSessionProbe));

        // 1. Mount unlocked and record active meeting notes + stop into summary sheet
        let tree = commitRender(appTree());
        expect(mountCount).toBe(1);
        expect(unmountCount).toBe(0);
        expect(presenterBox.current).not.toBeNull();

        await presenterBox.current!.Start({
            Title: 'Board Sync',
            DisclosureMethod: 'In-Person Written Notice',
            DisclosureNoticeText: DEFAULT_NOTETAKER_DISCLOSURE_TEXT,
            Confirmed: true,
        });
        presenterBox.current!.AppendEntry({ Speaker: 'You', Text: 'TODO: Send board packet', Kind: 'note' });
        await presenterBox.current!.AddBookmark('Q4 budget approved');
        await presenterBox.current!.Stop();

        tree = commitRender(appTree());
        let hosts = collectHosts(tree);
        expect(hosts.find((n) => n.props.testID === 'app-lock-overlay')).toBeUndefined();
        expect(hosts.find((n) => n.type === 'Modal')?.props.visible).toBe(true);
        expect(snapshotBox.current?.Entries).toHaveLength(2);
        expect(snapshotBox.current?.Summary?.Title).toBe('Board Sync');

        // 2. Device locks (e.g. backgrounding or locking phone during meeting)
        appLockMock.state = 'locked';
        tree = commitRender(appTree());
        hosts = collectHosts(tree);

        // Children stay mounted (no unmount / Dispose!)
        expect(mountCount).toBe(1);
        expect(unmountCount).toBe(0);

        // Lock overlay covers screen, content is hidden from interaction & accessibility, Modal is hidden, Android Back is blocked
        const overlay = hosts.find((n) => n.props.testID === 'app-lock-overlay');
        expect(overlay).toBeDefined();
        expect(overlay?.props.accessibilityViewIsModal).toBe(true);
        const content = hosts.find((n) => n.props.testID === 'app-lock-content');
        expect(content?.props.pointerEvents).toBe('none');
        expect(content?.props.importantForAccessibility).toBe('no-hide-descendants');
        expect(content?.props.accessibilityElementsHidden).toBe(true);
        expect(hosts.find((n) => n.type === 'Modal')?.props.visible).toBe(false);
        expect(backHandlerMock.listeners.size).toBe(1);
        for (const handler of backHandlerMock.listeners) {
            expect(handler()).toBe(true);
        }

        // 3. Biometric prompt in flight ('authenticating') still preserves mount, overlay, and hidden Modal
        appLockMock.state = 'authenticating';
        tree = commitRender(appTree());
        hosts = collectHosts(tree);
        expect(mountCount).toBe(1);
        expect(unmountCount).toBe(0);
        expect(hosts.find((n) => n.props.testID === 'app-lock-overlay')).toBeDefined();
        expect(hosts.find((n) => n.type === 'Modal')?.props.visible).toBe(false);

        // 4. Unlock -> overlay disappears, Modal summary sheet & all entries are restored untouched
        appLockMock.state = 'unlocked';
        tree = commitRender(appTree());
        hosts = collectHosts(tree);

        expect(mountCount).toBe(1);
        expect(unmountCount).toBe(0);
        expect(hosts.find((n) => n.props.testID === 'app-lock-overlay')).toBeUndefined();
        const unlockedContent = hosts.find((n) => n.props.testID === 'app-lock-content');
        expect(unlockedContent?.props.pointerEvents).toBe('auto');
        expect(unlockedContent?.props.importantForAccessibility).toBe('auto');
        expect(unlockedContent?.props.accessibilityElementsHidden).toBe(false);
        expect(hosts.find((n) => n.type === 'Modal')?.props.visible).toBe(true);
        expect(backHandlerMock.listeners.size).toBe(0);

        expect(presenterBox.current!.GetSnapshot().Entries).toHaveLength(2);
        expect(presenterBox.current!.GetSnapshot().Entries[0].Text).toBe('TODO: Send board packet');
        expect(presenterBox.current!.GetSnapshot().Entries[1].Text).toBe('Q4 budget approved');
        expect(presenterBox.current!.GetSnapshot().Summary?.Title).toBe('Board Sync');
    });

    it('hides open AgentPicker and AttachmentPicker Modals during locked and authenticating and restores them on unlock', () => {
        const renderPickers = () =>
            createElement(
                AppLockGate,
                null,
                createElement(
                    Fragment,
                    null,
                    createElement(AgentPicker, {
                        Visible: true,
                        Title: 'Choose default agent',
                        Subtitle: 'Applies to new chats',
                        SelectedName: 'Sage',
                        OnClose: vi.fn(),
                        OnSelect: vi.fn(),
                    }),
                    createElement(AttachmentPicker, {
                        Visible: true,
                        OnClose: vi.fn(),
                        OnPicked: vi.fn(),
                    }),
                ),
            );

        // Unlocked: both native Modals are visible
        appLockMock.state = 'unlocked';
        let modals = collectHosts(commitRender(renderPickers())).filter((n) => n.type === 'Modal');
        expect(modals).toHaveLength(2);
        expect(modals.every((m) => m.props.visible === true)).toBe(true);

        // Locked: both native Modals yield (visible === false) so neither floats above LockScreen
        appLockMock.state = 'locked';
        modals = collectHosts(commitRender(renderPickers())).filter((n) => n.type === 'Modal');
        expect(modals).toHaveLength(2);
        expect(modals.every((m) => m.props.visible === false)).toBe(true);

        // Authenticating: both native Modals remain hidden
        appLockMock.state = 'authenticating';
        modals = collectHosts(commitRender(renderPickers())).filter((n) => n.type === 'Modal');
        expect(modals).toHaveLength(2);
        expect(modals.every((m) => m.props.visible === false)).toBe(true);

        // Unlocked again: both native Modals seamlessly reappear with their open state preserved
        appLockMock.state = 'unlocked';
        modals = collectHosts(commitRender(renderPickers())).filter((n) => n.type === 'Modal');
        expect(modals).toHaveLength(2);
        expect(modals.every((m) => m.props.visible === true)).toBe(true);
    });

    it('static guard: no runtime source file under src/ or app/ uses raw react-native Modal outside LockAwareModal', () => {
        const detectRawModalUsage = (content: string): boolean => {
            const importsRawModal = /import\s*\{[^}]*\bModal\b[^}]*\}\s*from\s*['"]react-native['"]/.test(content);
            const rendersRawModal = /<Modal[\s>/]/.test(content);
            return importsRawModal || rendersRawModal;
        };

        // Positive controls: single-line & multi-line Modal imports and inline/multi-line/self-closing JSX
        expect(detectRawModalUsage("import { Modal, View } from 'react-native';")).toBe(true);
        expect(detectRawModalUsage("import {\n    ActivityIndicator,\n    Modal,\n    View,\n} from 'react-native';")).toBe(true);
        expect(detectRawModalUsage('<Modal visible={open} transparent>')).toBe(true);
        expect(detectRawModalUsage('<Modal\n    visible={Visible}\n>')).toBe(true);
        expect(detectRawModalUsage('<Modal/>')).toBe(true);

        // Negative controls: LockAwareModal and ModalProps type imports must not trigger false positives
        expect(
            detectRawModalUsage("import { LockAwareModal } from '@/auth/LockAwareModal';\n<LockAwareModal visible={open} />"),
        ).toBe(false);
        expect(detectRawModalUsage("import { type ModalProps, View } from 'react-native';")).toBe(false);
        expect(detectRawModalUsage("import { ModalProps, View } from 'react-native';")).toBe(false);

        const mobileAppRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
        const files = [
            ...listRuntimeTsFiles(join(mobileAppRoot, 'src')),
            ...listRuntimeTsFiles(join(mobileAppRoot, 'app')),
        ];
        const allowedPath = join(mobileAppRoot, 'src', 'auth', 'LockAwareModal.tsx');
        const violations: string[] = [];

        for (const file of files) {
            if (file === allowedPath) continue;
            const content = readFileSync(file, 'utf8');
            if (detectRawModalUsage(content)) {
                violations.push(relative(mobileAppRoot, file));
            }
        }

        expect(violations).toEqual([]);
    });
});
