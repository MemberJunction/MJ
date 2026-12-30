import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { RegisterClass } from '@memberjunction/global';
import { Icons } from '@/components/Icon';
import {
    ApplyOptimisticApprovalDecision,
    CountPendingApprovals,
    MJ_APPROVALS_ENTITY_NAME,
    RollbackApprovalDecision,
    type ApprovalDecision,
    type MobileApprovalItem,
} from '@/components/home/approvals-state';
import {
    MobileApprovalsStore,
    UseMobileApprovalsStore,
} from '@/components/home/approvals-store';
import {
    BaseMobileModulePlugin,
    type MobileDeepLinkHandler,
    type MobileHomeCardContribution,
    type MobileHomeCardProps,
    type MobilePluginSessionContext,
} from '@/host/BaseMobileModulePlugin';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Module key used in `BrandManifest.capabilities.enabledModules`. */
export const MJ_APPROVALS_MODULE_KEY = 'MJApprovals';

/** Props accepted by {@link PendingApprovalsHomeCard}. */
export interface PendingApprovalsHomeCardProps extends MobileHomeCardProps {
    /** Optional injected items (for tests). Production reads live `'MJ: AI Agent Requests'` data from {@link MobileApprovalsStore}. */
    readonly InitialItems?: readonly MobileApprovalItem[];
    /** Async decision persistence hook; rejecting rolls back the optimistic state. */
    readonly OnSubmitDecision?: (approvalId: string, decision: ApprovalDecision) => Promise<void>;
}

/**
 * Compact 1-Tap Pending Approvals Home card contributed by {@link MJApprovalsMobilePlugin}.
 *
 * Reads live pending requests from `'MJ: AI Agent Requests'` via {@link MobileApprovalsStore}
 * (hiding cleanly when no data source is available and showing an honest empty state when zero
 * pending items exist). Persists Approve / Reject via `BaseEntity.Save()` and rolls back on failure.
 */
export function PendingApprovalsHomeCard({
    InitialItems,
    OnSubmitDecision,
    OnNavigate,
}: PendingApprovalsHomeCardProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const storeSnapshot = UseMobileApprovalsStore();
    const isControlledFixture = InitialItems !== undefined;
    const [fixtureItems, setFixtureItems] = useState<readonly MobileApprovalItem[]>(() =>
        InitialItems ? [...InitialItems] : [],
    );

    const items = isControlledFixture ? fixtureItems : storeSnapshot.Items;
    const pendingCount = CountPendingApprovals(items);

    const handleDecision = useCallback(
        async (approvalId: string, decision: ApprovalDecision) => {
            if (!isControlledFixture) {
                await MobileApprovalsStore.Instance.SubmitDecision(
                    approvalId,
                    decision,
                    OnSubmitDecision,
                );
                return;
            }
            if (!OnSubmitDecision) {
                setFixtureItems((prev) =>
                    RollbackApprovalDecision(
                        prev,
                        approvalId,
                        'Cannot save decision: no persistence handler configured.',
                    ),
                );
                return;
            }
            setFixtureItems((prev) => ApplyOptimisticApprovalDecision(prev, approvalId, decision));
            try {
                await OnSubmitDecision(approvalId, decision);
            } catch (err) {
                const msg =
                    err instanceof Error && err.message.trim()
                        ? err.message.trim()
                        : 'Could not update approval';
                setFixtureItems((prev) => RollbackApprovalDecision(prev, approvalId, msg));
            }
        },
        [isControlledFixture, OnSubmitDecision],
    );

    // When connected to production store and no data source is available, hide the card cleanly.
    if (!isControlledFixture && !storeSnapshot.Loading && !storeSnapshot.Available) {
        return null;
    }

    return (
        <View style={styles.card} testID="home-approvals-card">
            <View style={styles.header}>
                <View style={styles.headerLeft}>
                    <Icons.CheckCircle size={16} color={Colors.brand} />
                    <Text style={styles.headerTitle}>Pending Approvals</Text>
                </View>
                <View style={styles.countPill}>
                    <Text style={styles.countPillText}>{pendingCount} pending</Text>
                </View>
            </View>

            {items.length === 0 ? (
                <View style={styles.emptyRow} testID="home-approvals-empty">
                    <Text style={styles.itemSummary}>
                        {storeSnapshot.Loading
                            ? 'Loading pending approvals…'
                            : 'No pending approvals right now.'}
                    </Text>
                </View>
            ) : (
                items.map((item) => {
                    const isPending = item.Status === 'pending';
                    const entityName = item.EntityName || MJ_APPROVALS_ENTITY_NAME;
                    const recordRoute = `/explorer/record/${encodeURIComponent(item.ID)}?entity=${encodeURIComponent(entityName)}`;
                    return (
                        <View key={item.ID} style={styles.itemRow} testID={`approval-row-${item.ID}`}>
                            <Pressable
                                style={styles.itemTop}
                                accessibilityRole="button"
                                onPress={() => OnNavigate(recordRoute)}
                            >
                                <View style={styles.itemBody}>
                                    <Text style={styles.itemTitle} numberOfLines={1}>
                                        {item.Title}
                                    </Text>
                                    <Text style={styles.itemMeta} numberOfLines={1}>
                                        {item.Requester}
                                        {item.RequestType ? ` · ${item.RequestType}` : ''}
                                        {item.AmountLabel ? ` · ${item.AmountLabel}` : ''}
                                    </Text>
                                    <Text style={styles.itemSummary} numberOfLines={1}>
                                        {item.Summary}
                                    </Text>
                                </View>
                            </Pressable>

                            {isPending && item.SupportsOneTap === false ? (
                                <View style={styles.actionRow}>
                                    <Pressable
                                        testID={`approval-review-${item.ID}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`Review ${item.Title}`}
                                        onPress={() => OnNavigate(recordRoute)}
                                        style={[styles.btn, styles.btnReview]}
                                    >
                                        <Text style={styles.btnReviewText}>Review & Respond</Text>
                                        <Icons.ChevronRight size={13} color={Colors.brand} strokeWidth={2.3} />
                                    </Pressable>
                                </View>
                            ) : isPending ? (
                                <View style={styles.actionRow}>
                                    <Pressable
                                        testID={`approval-approve-${item.ID}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`Approve ${item.Title}`}
                                        onPress={() => void handleDecision(item.ID, 'approved')}
                                        style={[styles.btn, styles.btnApprove]}
                                    >
                                        <Icons.Check size={13} color={Colors.inverse} strokeWidth={2.5} />
                                        <Text style={styles.btnApproveText}>Approve</Text>
                                    </Pressable>
                                    <Pressable
                                        testID={`approval-reject-${item.ID}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`Reject ${item.Title}`}
                                        onPress={() => void handleDecision(item.ID, 'rejected')}
                                        style={[styles.btn, styles.btnReject]}
                                    >
                                        <Icons.X size={13} color={Colors.danger} strokeWidth={2.3} />
                                        <Text style={styles.btnRejectText}>Reject</Text>
                                    </Pressable>
                                </View>
                            ) : (
                                <View
                                    testID={`approval-status-${item.ID}`}
                                    style={[
                                        styles.statusBadge,
                                        item.Status === 'approved' ? styles.statusApproved : styles.statusRejected,
                                    ]}
                                >
                                    <Text
                                        style={[
                                            styles.statusText,
                                            item.Status === 'approved'
                                                ? styles.statusApprovedText
                                                : styles.statusRejectedText,
                                        ]}
                                    >
                                        {item.FeedbackMessage ?? (item.Status === 'approved' ? 'Approved' : 'Rejected')}
                                    </Text>
                                </View>
                            )}

                            {isPending && item.FeedbackMessage ? (
                                <Text style={styles.errorFeedback}>{item.FeedbackMessage}</Text>
                            ) : null}
                        </View>
                    );
                })
            )}
        </View>
    );
}

/**
 * Built-in Mobile Module Plugin contributing the 1-Tap Pending Approvals Home card
 * and `approval/:id` deep-link handler backed by `'MJ: AI Agent Requests'`.
 */
@RegisterClass(BaseMobileModulePlugin, MJ_APPROVALS_MODULE_KEY)
export class MJApprovalsMobilePlugin extends BaseMobileModulePlugin {
    public get ModuleKey(): string {
        return MJ_APPROVALS_MODULE_KEY;
    }

    public get DisplayName(): string {
        return 'Approvals';
    }

    public get ApplicationSlug(): string {
        return 'mj-approvals';
    }

    public override get HomeCardContributions(): readonly MobileHomeCardContribution[] {
        return [
            {
                CardID: 'mj-pending-approvals',
                Title: 'Pending Approvals',
                Priority: 10,
                Component: PendingApprovalsHomeCard,
            },
        ];
    }

    public override get DeepLinkHandlers(): readonly MobileDeepLinkHandler[] {
        return [
            {
                Pattern: 'approval/:id',
                ResolveRoute: (params) => {
                    const id = params['id']?.trim();
                    if (!id) return null;
                    return {
                        Route: '/explorer/record/[id]',
                        Params: { id, entity: MJ_APPROVALS_ENTITY_NAME },
                    };
                },
            },
        ];
    }

    public override async OnSessionReady(_ctx: MobilePluginSessionContext): Promise<void> {
        await MobileApprovalsStore.Instance.Refresh();
    }
}

/** Tree-shaking guard ensuring `@RegisterClass` side effects execute in production bundles. */
export function LoadMJApprovalsMobilePlugin(): void {
    /* intentionally empty — preserves @RegisterClass registration */
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        card: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            ...Shadow.card,
        },
        header: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 13,
            paddingVertical: 11,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 7 },
        headerTitle: { fontSize: 13.5, fontWeight: Type.bold, color: Colors.ink },
        countPill: {
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderRadius: Radius.pill,
            backgroundColor: Colors.brandSoft,
        },
        countPillText: { fontSize: 11, fontWeight: Type.bold, color: Colors.brand },
        emptyRow: {
            paddingHorizontal: 13,
            paddingVertical: 14,
        },
        itemRow: {
            paddingHorizontal: 13,
            paddingVertical: 11,
            gap: 8,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        itemTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
        itemBody: { flex: 1, gap: 2 },
        itemTitle: { fontSize: 14, fontWeight: Type.semibold, color: Colors.ink },
        itemMeta: { fontSize: 12, fontWeight: Type.medium, color: Colors.ink2 },
        itemSummary: { fontSize: 12, color: Colors.ink3 },
        actionRow: { flexDirection: 'row', gap: 8 },
        btn: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderRadius: Radius.md,
        },
        btnApprove: { backgroundColor: Colors.positive },
        btnApproveText: { fontSize: 12.5, fontWeight: Type.bold, color: Colors.inverse },
        btnReject: {
            backgroundColor: Colors.dangerSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        btnRejectText: { fontSize: 12.5, fontWeight: Type.bold, color: Colors.danger },
        btnReview: {
            backgroundColor: Colors.brandSoft,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        btnReviewText: { fontSize: 12.5, fontWeight: Type.bold, color: Colors.brand },
        statusBadge: {
            alignSelf: 'flex-start',
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: Radius.pill,
        },
        statusApproved: { backgroundColor: Colors.positiveSoft },
        statusRejected: { backgroundColor: Colors.dangerSoft },
        statusText: { fontSize: 12, fontWeight: Type.bold },
        statusApprovedText: { color: Colors.positive },
        statusRejectedText: { color: Colors.danger },
        errorFeedback: { fontSize: 11.5, color: Colors.danger },
    });
