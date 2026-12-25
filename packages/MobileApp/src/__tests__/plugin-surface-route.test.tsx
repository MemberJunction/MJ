import { Fragment, isValidElement, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const routeMocks = vi.hoisted(() => ({
    searchParams: {} as Record<string, string | string[] | undefined>,
    enabledModules: undefined as readonly string[] | undefined,
    tabs: undefined as readonly string[] | undefined,
    back: vi.fn(),
    replace: vi.fn(),
    canGoBack: vi.fn(() => false),
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView',
}));

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return {
                extra: {
                    mjBrand: {
                        slug: 'icf-summit',
                        displayName: 'ICF Summit 2027',
                        capabilities: {
                            enabledModules: routeMocks.enabledModules,
                            tabs: routeMocks.tabs,
                        },
                    },
                },
            };
        },
    },
}));

vi.mock('expo-router', () => ({
    Redirect: 'Redirect',
    useLocalSearchParams: () => routeMocks.searchParams,
    useRouter: () => ({
        back: routeMocks.back,
        replace: routeMocks.replace,
        canGoBack: routeMocks.canGoBack,
    }),
}));

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return {
        ...actual,
        useState<T>(initial: T | (() => T)) {
            const val = typeof initial === 'function' ? (initial as () => T)() : initial;
            return [val, vi.fn()] as const;
        },
        useMemo<T>(factory: () => T) {
            return factory();
        },
        useCallback<T extends (...args: never[]) => unknown>(fn: T) {
            return fn;
        },
    };
});

import { RegisterClass } from '@memberjunction/global';
import {
    BaseMobileModulePlugin,
    MobileModulePluginRegistry,
    type MobileDeepLinkHandler,
} from '@/host/BaseMobileModulePlugin';
import { BaseMobileResource, type MobileResourceProps } from '@/host/BaseMobileResource';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import {
    BuildExpoRouterHrefForPluginMatch,
    BuildExpoRouterPathStringForPluginMatch,
} from '@/navigation/plugin-deep-link-matcher';
import PluginSurfaceRouteScreen from '../../app/(tabs)/(plugins)/plugin/[slug]';

const capturedCustomProps: MobileResourceProps[] = [];

function CustomDetailProbeScreen(props: MobileResourceProps) {
    capturedCustomProps.push(props);
    return (
        <View testID="custom-detail-probe">
            <Text testID="custom-detail-token">{props.RouteParams?.['token'] ?? ''}</Text>
        </View>
    );
}

@RegisterClass(BaseMobileResource, 'CustomSecondaryDetailResource')
class CustomSecondaryDetailResource extends BaseMobileResource {
    public get Component(): ComponentType<MobileResourceProps> {
        return CustomDetailProbeScreen;
    }

    public override get Title(): string | null {
        return 'Custom Detail';
    }
}

@RegisterClass(BaseMobileModulePlugin, 'CustomSecondaryPlugin')
class CustomSecondaryPlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return 'CustomSecondaryPlugin';
    }
    public get DisplayName(): string {
        return 'Custom Secondary';
    }
    public get ApplicationSlug(): string {
        return 'custom-secondary';
    }
    public override get EnabledByDefault(): boolean {
        return false;
    }
    public override get ExtraResourceDriverClasses(): readonly string[] {
        return ['CustomSecondaryDetailResource'];
    }
    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'custom/detail/:token',
                ResolveRoute: (params) => ({
                    Route: '/plugin/[slug]',
                    Params: { slug: 'custom-detail', token: params['token'] ?? '' },
                    DriverClass: 'CustomSecondaryDetailResource',
                }),
            },
        ];
    }
}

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

beforeAll(() => {
    LoadReferenceEventsMobilePlugin();
    expect(CustomSecondaryDetailResource).toBeDefined();
    expect(CustomSecondaryPlugin).toBeDefined();
});

beforeEach(() => {
    routeMocks.searchParams = {};
    routeMocks.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
    routeMocks.tabs = undefined;
    routeMocks.back.mockReset();
    routeMocks.replace.mockReset();
    capturedCustomProps.length = 0;
});

describe('Hosted /plugin/[slug] route params & DriverClass delivery (F-2)', () => {
    it('delivers sessionId via RouteParams to EventsAgendaScreen and highlights the targeted session', () => {
        routeMocks.searchParams = { slug: 'events-agenda', sessionId: 'icf-keynote-01' };
        const tree = expandElement(PluginSurfaceRouteScreen());

        const banner = findAllNodes(tree, (n) => n.props.testID === 'events-agenda-selected-session');
        expect(banner).toHaveLength(1);
        expect(collectText(banner[0]!)).toContain('Opening Keynote: Coaching & AI Governance 2027');

        const selectedCard = findAllNodes(tree, (n) => n.props.testID === 'events-session-icf-keynote-01');
        expect(selectedCard).toHaveLength(1);
        expect(collectText(selectedCard[0]!)).toContain('Selected');
    });

    it('delivers code via RouteParams to EventsCheckInScreen and renders the deep-linked code', () => {
        routeMocks.searchParams = { slug: 'events-checkin', code: 'CONF-2027' };
        const tree = expandElement(PluginSurfaceRouteScreen());

        const codeBadge = findAllNodes(tree, (n) => n.props.testID === 'events-checkin-code');
        expect(codeBadge).toHaveLength(1);
        expect(collectText(codeBadge[0]!)).toContain('CONF-2027');
    });

    it('forwards and honors authorized Resolution.DriverClass on /plugin/[slug] and rejects unauthorized driverClass fail-closed', () => {
        const match = MobileModulePluginRegistry.Instance.MatchDeepLink('morecheese://custom/detail/tok-88', [
            'CustomSecondaryPlugin',
        ]);
        expect(match).not.toBeNull();
        expect(BuildExpoRouterHrefForPluginMatch(match!)).toEqual({
            pathname: '/plugin/[slug]',
            params: {
                slug: 'custom-detail',
                token: 'tok-88',
                driverClass: 'CustomSecondaryDetailResource',
            },
        });
        expect(BuildExpoRouterPathStringForPluginMatch(match!)).toBe(
            '/plugin/custom-detail?token=tok-88&driverClass=CustomSecondaryDetailResource',
        );

        // Authorized when CustomSecondaryPlugin is enabled
        routeMocks.enabledModules = ['CustomSecondaryPlugin'];
        routeMocks.searchParams = {
            slug: 'custom-detail',
            token: 'tok-88',
            driverClass: 'CustomSecondaryDetailResource',
        };
        const authorizedTree = expandElement(PluginSurfaceRouteScreen());
        const tokenNode = findAllNodes(authorizedTree, (n) => n.props.testID === 'custom-detail-token');
        expect(tokenNode).toHaveLength(1);
        expect(collectText(tokenNode[0]!)).toBe('tok-88');
        expect(capturedCustomProps[0]?.RouteParams).toEqual({ token: 'tok-88' });
        expect(capturedCustomProps[0]?.NavItem.DriverClass).toBe('CustomSecondaryDetailResource');

        // Rejected fail-closed when CustomSecondaryPlugin is NOT enabled
        routeMocks.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        const blockedTree = expandElement(PluginSurfaceRouteScreen());
        expect(findAllNodes(blockedTree, (n) => n.props.testID === 'custom-detail-probe')).toHaveLength(0);
    });

    it('redirects cleanly to OrderedTabs[0] (/plugin/events-agenda) when slug is missing on a plugin-first brand instead of showing Module surface unavailable (F-1)', () => {
        // Case A: schema-valid tabs ['you'] with BizAppsEvents enabled -> OrderedTabs[0] is events-agenda
        routeMocks.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        routeMocks.tabs = ['you'];
        routeMocks.searchParams = {};
        const treeYouOnly = expandElement(PluginSurfaceRouteScreen());
        const redirectYouOnly = findAllNodes(treeYouOnly, (n) => n.type === 'Redirect');
        expect(redirectYouOnly).toHaveLength(1);
        expect(redirectYouOnly[0]?.props.href).toBe('/plugin/events-agenda');

        // Case B: explicit tabs ['events-agenda', 'you'] with literal '[slug]' placeholder
        routeMocks.tabs = ['events-agenda', 'you'];
        routeMocks.searchParams = { slug: '[slug]' };
        const treePlaceholder = expandElement(PluginSurfaceRouteScreen());
        const redirectPlaceholder = findAllNodes(treePlaceholder, (n) => n.type === 'Redirect');
        expect(redirectPlaceholder).toHaveLength(1);
        expect(redirectPlaceholder[0]?.props.href).toBe('/plugin/events-agenda');
    });
});
