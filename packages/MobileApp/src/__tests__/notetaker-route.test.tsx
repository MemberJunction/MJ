/**
 * @fileoverview Route-level unit tests for `app/notetaker.tsx` verifying:
 * - F-3: Native iOS swipe-back gesture is disabled (`Stack.Screen options={{ gestureEnabled: false }}`)
 *   whenever `HasUnsavedNotetakerSession(snapshot)` is true, and re-enabled when clean/saved,
 *   alongside the `beforeRemove` Back confirmation guard.
 * - F-7: Conversation save retry after a failed `SaveConversationNote` reuses the already-created
 *   conversation ID across re-renders, re-saves after editing an action item reuse that ID, and
 *   starting a new note session resets the target so the next session creates a fresh conversation.
 */

import { Fragment, isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hookState = vi.hoisted(() => {
    type EffectEntry = { deps: readonly unknown[] | undefined; cleanup?: () => void };
    return {
        slots: [] as unknown[],
        cursor: 0,
        dirty: false,
        pendingEffects: [] as Array<() => void>,
        mountedEffects: [] as EffectEntry[],
        reset() {
            this.slots = [];
            this.cursor = 0;
            this.dirty = false;
            this.pendingEffects = [];
            this.mountedEffects = [];
        },
        unmount() {
            for (const entry of this.mountedEffects) {
                entry.cleanup?.();
            }
            this.reset();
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
        useState<T>(initial: T | (() => T)) {
            const idx = hookState.cursor++;
            if (!(idx in hookState.slots)) {
                hookState.slots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
            }
            const setState = (next: T | ((prev: T) => T)) => {
                const prev = hookState.slots[idx] as T;
                const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
                if (!Object.is(prev, value)) {
                    hookState.slots[idx] = value;
                    hookState.dirty = true;
                }
            };
            return [hookState.slots[idx] as T, setState] as const;
        },
        useRef<T>(initial: T) {
            const idx = hookState.cursor++;
            if (!(idx in hookState.slots)) {
                hookState.slots[idx] = { current: initial };
            }
            return hookState.slots[idx] as { current: T };
        },
        useMemo<T>(factory: () => T, deps: readonly unknown[]) {
            const idx = hookState.cursor++;
            const existing = hookState.slots[idx] as { deps: readonly unknown[]; value: T } | undefined;
            if (!existing || !depsEqual(existing.deps, deps)) {
                const value = factory();
                hookState.slots[idx] = { deps, value };
                return value;
            }
            return existing.value;
        },
        useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
            const idx = hookState.cursor++;
            const existing = hookState.slots[idx] as { deps: readonly unknown[] | undefined; cleanup?: () => void } | undefined;
            if (!existing || !deps || !depsEqual(existing.deps, deps)) {
                hookState.pendingEffects.push(() => {
                    existing?.cleanup?.();
                    const cleanup = effect();
                    const entry = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
                    hookState.slots[idx] = entry;
                    hookState.mountedEffects.push(entry);
                });
            }
        },
    };
});

type BeforeRemoveListener = (event: {
    data: { action: { type: string } };
    preventDefault: () => void;
}) => void;

const navMock = vi.hoisted(() => ({
    params: {} as { conversationId?: string; title?: string },
    beforeRemoveListeners: [] as BeforeRemoveListener[],
    dispatch: vi.fn(),
    back: vi.fn(),
    reset() {
        this.params = {};
        this.beforeRemoveListeners = [];
        this.dispatch.mockClear();
        this.back.mockClear();
    },
}));

const alertMock = vi.hoisted(() => ({
    calls: [] as Array<{
        title: string;
        message?: string;
        buttons?: Array<{ text?: string; style?: string; onPress?: () => void }>;
    }>,
    alert(
        title: string,
        message?: string,
        buttons?: Array<{ text?: string; style?: string; onPress?: () => void }>,
    ) {
        alertMock.calls.push({ title, message, buttons });
    },
    reset() {
        this.calls = [];
    },
}));

const servicesMock = vi.hoisted(() => ({
    createConversation: vi.fn<(title: string) => Promise<{ id: string } | null>>(),
    saveConversationNote: vi.fn<
        (params: { ConversationId: string; Text: string }) => Promise<{ Success: boolean; ErrorMessage?: string }>
    >(),
}));

vi.mock('react-native', () => ({
    Alert: { alert: alertMock.alert },
    Keyboard: { addListener: vi.fn(() => ({ remove: vi.fn() })) },
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Pressable: 'Pressable',
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 0.5, absoluteFillObject: {} },
    Text: 'Text',
    View: 'View',
    Platform: { OS: 'ios' },
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
}));

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => {}),
}));

vi.mock('expo-router', () => ({
    router: { back: navMock.back },
    Stack: { Screen: 'StackScreen' },
    useLocalSearchParams: () => navMock.params,
    useNavigation: () => ({
        dispatch: navMock.dispatch,
        addListener: (event: string, listener: BeforeRemoveListener) => {
            if (event === 'beforeRemove') {
                navMock.beforeRemoveListeners.push(listener);
            }
            return () => {
                navMock.beforeRemoveListeners = navMock.beforeRemoveListeners.filter((l) => l !== listener);
            };
        },
    }),
}));

vi.mock('@/components/Icon', async () => {
    const { createElement: h } = await import('react');
    return { Icons: new Proxy({}, { get: (_target, name) => () => h('Icon', { name: String(name) }) }) };
});

vi.mock('@/data/services/agents', () => ({
    CreateConversation: (...args: [string]) => servicesMock.createConversation(...args),
    SaveConversationNote: (
        ...args: [{ ConversationId: string; Text: string }]
    ) => servicesMock.saveConversationNote(...args),
}));

vi.mock('@/notetaker/NotetakerScreenBody', () => ({
    NotetakerScreenBody: 'NotetakerScreenBody',
}));

import NotetakerScreen from '../../app/notetaker';
import type { NotetakerScreenBodyProps } from '@/notetaker/NotetakerScreenBody';

type HostNode = { type: string; props: Record<string, unknown>; children: RenderOutput };
type RenderOutput = string | number | HostNode | RenderOutput[] | null;

function expandElement(node: unknown): RenderOutput {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map(expandElement);
    if (!isValidElement(node)) return null;
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (el.type === Fragment) return expandElement(el.props.children);
    if (typeof el.type === 'function') return expandElement((el.type as (p: Record<string, unknown>) => unknown)(el.props));
    return { type: el.type as string, props: el.props, children: expandElement(el.props.children) };
}

function collectHosts(node: RenderOutput): HostNode[] {
    if (node == null || typeof node === 'string' || typeof node === 'number') return [];
    if (Array.isArray(node)) return node.flatMap(collectHosts);
    return [node, ...collectHosts(node.children)];
}

function renderScreen(): { hosts: HostNode[]; stackScreen: HostNode; bodyProps: NotetakerScreenBodyProps } {
    let lastTree: RenderOutput = null;
    let passes = 0;
    const maxPasses = 25;
    do {
        hookState.dirty = false;
        hookState.cursor = 0;
        lastTree = expandElement(NotetakerScreen());
        const effects = hookState.pendingEffects.splice(0);
        for (const run of effects) {
            run();
        }
        passes += 1;
    } while (hookState.dirty && passes < maxPasses);

    const hosts = collectHosts(lastTree);
    const stackScreen = hosts.find((n) => n.type === 'StackScreen');
    const body = hosts.find((n) => n.type === 'NotetakerScreenBody');
    if (!stackScreen || !body) {
        throw new Error('Expected StackScreen and NotetakerScreenBody in NotetakerScreen render output');
    }
    return {
        hosts,
        stackScreen,
        bodyProps: body.props as unknown as NotetakerScreenBodyProps,
    };
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
        await Promise.resolve();
    }
}

describe('NotetakerScreen route integration (F-3 & F-7)', () => {
    beforeEach(() => {
        hookState.reset();
        navMock.reset();
        alertMock.reset();
        servicesMock.createConversation.mockReset();
        servicesMock.saveConversationNote.mockReset();
    });

    afterEach(() => {
        hookState.unmount();
    });

    it('disables native iOS swipe-back via Stack.Screen gestureEnabled while unsaved and re-enables when clean/saved (F-3)', async () => {
        servicesMock.createConversation.mockResolvedValue({ id: 'conv-1' });
        servicesMock.saveConversationNote.mockResolvedValue({ Success: true });

        // 1. Clean initial mount -> swipe-back enabled
        let rendered = renderScreen();
        expect(rendered.stackScreen.props.options).toEqual({ gestureEnabled: true });

        // 2. Confirm disclosure and start session -> active session disables swipe-back
        rendered.bodyProps.OnToggleDisclosureConfirmed();
        rendered = renderScreen();
        rendered.bodyProps.OnStart();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.ControlState.Status).toBe('recording');
        expect(rendered.stackScreen.props.options).toEqual({ gestureEnabled: false });

        // 3. Add a note + action item and end session -> unsaved summary keeps swipe-back disabled
        rendered.bodyProps.OnChangeDraftNote('TODO: Ship swipe guard test');
        rendered = renderScreen();
        rendered.bodyProps.OnAddNote();
        rendered = renderScreen();
        rendered.bodyProps.OnStop();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.ControlState.Status).toBe('idle');
        expect(rendered.bodyProps.Snapshot.Summary).not.toBeNull();
        expect(rendered.stackScreen.props.options).toEqual({ gestureEnabled: false });

        // 4. beforeRemove guard also protects Header/Android Back while unsaved
        expect(navMock.beforeRemoveListeners).toHaveLength(1);
        const preventDefault = vi.fn();
        navMock.beforeRemoveListeners[0]({ data: { action: { type: 'GO_BACK' } }, preventDefault });
        expect(preventDefault).toHaveBeenCalledTimes(1);
        expect(alertMock.calls).toHaveLength(1);
        expect(alertMock.calls[0].title).toBe('Discard unsaved notes?');

        // 5. Saving summary marks session clean -> re-enables swipe-back
        rendered.bodyProps.OnSaveToConversation();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.SaveFeedback).toBe('saved');
        expect(rendered.stackScreen.props.options).toEqual({ gestureEnabled: true });

        // 6. Toggling an action item marks session unsaved again -> disables swipe-back again
        const firstActionId = rendered.bodyProps.Snapshot.Summary!.ActionItems[0].Id;
        rendered.bodyProps.OnToggleActionItem(firstActionId);
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.SaveFeedback).toBe('idle');
        expect(rendered.stackScreen.props.options).toEqual({ gestureEnabled: false });
    });

    it('reuses created conversation ID on retry after failed save, reuses after action edits, and resets for a new session (F-7)', async () => {
        let seq = 0;
        servicesMock.createConversation.mockImplementation(async () => {
            seq += 1;
            return { id: `conv-auto-${seq}` };
        });
        servicesMock.saveConversationNote
            .mockResolvedValueOnce({ Success: false, ErrorMessage: 'Gateway timeout' })
            .mockResolvedValue({ Success: true });

        // Start session without route conversationId
        let rendered = renderScreen();
        rendered.bodyProps.OnToggleDisclosureConfirmed();
        rendered = renderScreen();
        rendered.bodyProps.OnStart();
        await flushMicrotasks();
        rendered = renderScreen();
        rendered.bodyProps.OnChangeDraftNote('TODO: Follow up with design');
        rendered = renderScreen();
        rendered.bodyProps.OnAddNote();
        rendered = renderScreen();
        rendered.bodyProps.OnStop();
        await flushMicrotasks();
        rendered = renderScreen();

        // Save #1: CreateConversation succeeds (conv-auto-1), SaveConversationNote fails
        rendered.bodyProps.OnSaveToConversation();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.SaveFeedback).toBe('failed');
        expect(rendered.bodyProps.Snapshot.SaveError).toContain('Gateway timeout');
        expect(servicesMock.createConversation).toHaveBeenCalledTimes(1);

        // Save #2 (retry after re-render): MUST reuse conv-auto-1, NOT create a second conversation
        rendered.bodyProps.OnSaveToConversation();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.SaveFeedback).toBe('saved');
        expect(servicesMock.createConversation).toHaveBeenCalledTimes(1);
        expect(servicesMock.saveConversationNote).toHaveBeenLastCalledWith(
            expect.objectContaining({ ConversationId: 'conv-auto-1' }),
        );

        // Edit action item and save #3: still reuses conv-auto-1
        const actionId = rendered.bodyProps.Snapshot.Summary!.ActionItems[0].Id;
        rendered.bodyProps.OnToggleActionItem(actionId);
        rendered = renderScreen();
        rendered.bodyProps.OnSaveToConversation();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.SaveFeedback).toBe('saved');
        expect(servicesMock.createConversation).toHaveBeenCalledTimes(1);
        expect(servicesMock.saveConversationNote).toHaveBeenLastCalledWith(
            expect.objectContaining({ ConversationId: 'conv-auto-1' }),
        );

        // Start a brand-new session -> resets conversation target so second session creates conv-auto-2
        rendered.bodyProps.OnStart();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.ControlState.Status).toBe('recording');
        rendered.bodyProps.OnChangeDraftNote('Second meeting note');
        rendered = renderScreen();
        rendered.bodyProps.OnAddNote();
        rendered = renderScreen();
        rendered.bodyProps.OnStop();
        await flushMicrotasks();
        rendered = renderScreen();

        rendered.bodyProps.OnSaveToConversation();
        await flushMicrotasks();
        rendered = renderScreen();
        expect(rendered.bodyProps.Snapshot.SaveFeedback).toBe('saved');
        expect(servicesMock.createConversation).toHaveBeenCalledTimes(2);
        expect(servicesMock.saveConversationNote).toHaveBeenLastCalledWith(
            expect.objectContaining({ ConversationId: 'conv-auto-2' }),
        );
    });
});
