import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const expoConfigState = vi.hoisted(() => ({
    androidPackage: undefined as string | undefined,
    iosAppStoreId: undefined as string | undefined,
}));

const platformState = vi.hoisted(() => ({
    os: 'ios' as 'ios' | 'android',
}));

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        Platform: {
            ...actual.Platform,
            get OS() {
                return platformState.os;
            },
        },
    };
});

vi.mock('expo-updates', () => ({
    isEnabled: false,
    checkForUpdateAsync: vi.fn(async () => ({ isAvailable: false })),
    fetchUpdateAsync: vi.fn(async () => ({ isNew: false })),
    reloadAsync: vi.fn(async () => undefined),
}));

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return {
                version: '1.0.0',
                android: expoConfigState.androidPackage
                    ? { package: expoConfigState.androidPackage }
                    : undefined,
                extra: {
                    mjBrand: expoConfigState.iosAppStoreId
                        ? { iosAppStoreId: expoConfigState.iosAppStoreId }
                        : {},
                },
            };
        },
    },
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('@/components/Icon', () => ({
    Icons: new Proxy({}, { get: () => () => null }),
}));

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ children }: { children?: ReactNode }) => children ?? null,
}));

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return {
        ...actual,
        useState<T>(initial: T | (() => T)) {
            const val = typeof initial === 'function' ? (initial as () => T)() : initial;
            return [val, vi.fn()] as const;
        },
        useCallback<T extends (...args: never[]) => unknown>(fn: T) {
            return fn;
        },
        useMemo<T>(factory: () => T) {
            return factory();
        },
    };
});

import type { MobileClientVersionPolicy } from '@/brand/runtime-brand-hydration';
import { HardUpdateModal } from '@/updates/HardUpdateModal';

interface TreeNode {
    type: string;
    props: Record<string, unknown>;
    children: Array<TreeNode | string>;
}

function expandElement(node: ReactNode): Array<TreeNode | string> {
    if (node === null || node === undefined || typeof node === 'boolean') return [];
    if (typeof node === 'string' || typeof node === 'number') return [String(node)];
    if (Array.isArray(node)) {
        return node.flatMap((child) => expandElement(child));
    }
    if (!isValidElement(node)) return [];
    const el = node as ReactElement<Record<string, unknown>>;
    if (el.type === Fragment) {
        return expandElement(el.props.children as ReactNode);
    }
    if (typeof el.type === 'function') {
        const rendered = (el.type as (p: Record<string, unknown>) => ReactNode)(el.props);
        return expandElement(rendered);
    }
    const children = expandElement(el.props.children as ReactNode);
    return [{ type: String(el.type), props: el.props, children }];
}

function findAllNodes(nodes: Array<TreeNode | string>, predicate: (node: TreeNode) => boolean): TreeNode[] {
    const out: TreeNode[] = [];
    for (const n of nodes) {
        if (typeof n === 'string') continue;
        if (predicate(n)) out.push(n);
        out.push(...findAllNodes(n.children, predicate));
    }
    return out;
}

function collectText(node: TreeNode | string): string {
    if (typeof node === 'string') return node;
    return node.children.map(collectText).join('');
}

const FORCE_POLICY_NO_URL: MobileClientVersionPolicy = {
    minSupportedVersion: '2.0.0',
    recommendedVersion: '2.1.0',
    updateUrl: null,
    releaseNotesUrl: null,
    forceUpdate: true,
    message: null,
};

beforeEach(() => {
    platformState.os = 'ios';
    expoConfigState.iosAppStoreId = undefined;
    expoConfigState.androidPackage = undefined;
});

describe('HardUpdateModal branded store link resolution (F-1)', () => {
    it('never hardcodes id0 or org.memberjunction.mobile in HardUpdateModal.tsx', () => {
        const src = readFileSync(resolve(__dirname, '../updates/HardUpdateModal.tsx'), 'utf8');
        expect(src).not.toContain('id0');
        expect(src).not.toContain('org.memberjunction.mobile');
    });

    it('opens the branded iOS App Store URL when policy.updateUrl is null', async () => {
        platformState.os = 'ios';
        expoConfigState.iosAppStoreId = '6501234567';
        const openUrl = vi.fn(async () => undefined);

        const tree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: FORCE_POLICY_NO_URL,
                CurrentVersion: '1.0.0',
                OpenUrl: openUrl,
            }),
        );

        const actionBtn = findAllNodes(tree, (n) => n.props.testID === 'hard-update-action-btn');
        expect(actionBtn).toHaveLength(1);
        expect(findAllNodes(tree, (n) => n.props.testID === 'hard-update-manual-note')).toHaveLength(0);

        await (actionBtn[0]!.props.onPress as () => Promise<void>)();
        expect(openUrl).toHaveBeenCalledWith('itms-apps://itunes.apple.com/app/id6501234567');
    });

    it('opens the branded Android Google Play URL when policy.updateUrl is null', async () => {
        platformState.os = 'android';
        expoConfigState.androidPackage = 'org.acmeassoc.members';
        const openUrl = vi.fn(async () => undefined);

        const tree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: FORCE_POLICY_NO_URL,
                CurrentVersion: '1.0.0',
                OpenUrl: openUrl,
            }),
        );

        const actionBtn = findAllNodes(tree, (n) => n.props.testID === 'hard-update-action-btn');
        expect(actionBtn).toHaveLength(1);

        await (actionBtn[0]!.props.onPress as () => Promise<void>)();
        expect(openUrl).toHaveBeenCalledWith('market://details?id=org.acmeassoc.members');
    });

    it('hides the store button and shows manual app-store guidance when no store ID or policy URL is configured', () => {
        platformState.os = 'ios';
        expoConfigState.iosAppStoreId = undefined;
        expoConfigState.androidPackage = undefined;
        const openUrl = vi.fn(async () => undefined);

        const iosTree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: FORCE_POLICY_NO_URL,
                CurrentVersion: '1.0.0',
                OpenUrl: openUrl,
            }),
        );
        expect(findAllNodes(iosTree, (n) => n.props.testID === 'hard-update-action-btn')).toHaveLength(0);
        const iosNote = findAllNodes(iosTree, (n) => n.props.testID === 'hard-update-manual-note');
        expect(iosNote).toHaveLength(1);
        expect(collectText(iosNote[0]!)).toContain('open your app store manually');
        expect(openUrl).not.toHaveBeenCalled();

        platformState.os = 'android';
        const androidTree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: FORCE_POLICY_NO_URL,
                CurrentVersion: '1.0.0',
                OpenUrl: openUrl,
            }),
        );
        expect(findAllNodes(androidTree, (n) => n.props.testID === 'hard-update-action-btn')).toHaveLength(0);
        expect(findAllNodes(androidTree, (n) => n.props.testID === 'hard-update-manual-note')).toHaveLength(1);
    });

    it('honors an explicit server Policy.updateUrl over defaults', async () => {
        const openUrl = vi.fn(async () => undefined);
        const tree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: {
                    ...FORCE_POLICY_NO_URL,
                    updateUrl: 'https://apps.apple.com/app/id999999999',
                },
                CurrentVersion: '1.0.0',
                OpenUrl: openUrl,
            }),
        );

        const actionBtn = findAllNodes(tree, (n) => n.props.testID === 'hard-update-action-btn');
        expect(actionBtn).toHaveLength(1);
        await (actionBtn[0]!.props.onPress as () => Promise<void>)();
        expect(openUrl).toHaveBeenCalledWith('https://apps.apple.com/app/id999999999');
    });

    it('renders "Use a different workspace" ONLY when AllowWorkspaceReset is true (Tier 1 switched workspace) and keeps Tier 3 non-dismissible (F-3)', async () => {
        const onResetWorkspace = vi.fn(async () => undefined);

        // Tier 3 locked build (AllowWorkspaceReset omitted/false): no escape button rendered
        const tier3Tree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: FORCE_POLICY_NO_URL,
                CurrentVersion: '1.0.0',
                AllowWorkspaceReset: false,
                OnResetWorkspace: onResetWorkspace,
            }),
        );
        expect(findAllNodes(tier3Tree, (n) => n.props.testID === 'hard-update-switch-workspace-btn')).toHaveLength(0);

        // Tier 1 switched workspace (AllowWorkspaceReset: true): renders escape button and invokes reset
        const tier1Tree = expandElement(
            HardUpdateModal({
                Visible: true,
                Policy: FORCE_POLICY_NO_URL,
                CurrentVersion: '1.0.0',
                AllowWorkspaceReset: true,
                OnResetWorkspace: onResetWorkspace,
            }),
        );
        const resetBtn = findAllNodes(tier1Tree, (n) => n.props.testID === 'hard-update-switch-workspace-btn');
        expect(resetBtn).toHaveLength(1);
        expect(collectText(resetBtn[0]!)).toContain('Use a different workspace');
        await (resetBtn[0]!.props.onPress as () => Promise<void>)();
        expect(onResetWorkspace).toHaveBeenCalledTimes(1);

        // Verify BootGate gates AllowWorkspaceReset strictly on allowServerSwitching && hasSwitchedServer
        const bootGateSrc = readFileSync(resolve(__dirname, '../boot/BootGate.tsx'), 'utf8');
        expect(bootGateSrc).toContain('const canResetWorkspace = allowServerSwitching && hasSwitchedServer;');
        expect(bootGateSrc).toContain('AllowWorkspaceReset={canResetWorkspace}');
        expect(bootGateSrc).toContain('OnResetWorkspace={canResetWorkspace ? resetToDefaultServer : undefined}');

        // Verify MJProviderRoot calls ClearPersistedTier1ServerOverride() in production resetToDefaultServer
        const providerSrc = readFileSync(resolve(__dirname, '../providers/mj-provider.tsx'), 'utf8');
        expect(providerSrc).toContain('ClearPersistedTier1ServerOverride()');
        expect(providerSrc).toContain('coordinator.ResetToDefaultServer()');
    });
});
