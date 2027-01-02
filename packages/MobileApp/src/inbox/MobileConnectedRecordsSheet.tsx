/**
 * @fileoverview Translucent pull-up Connected Records & Related Context sheet.
 * Renders 3-color semantic pills (Entity Record blue,
 * Doc / Policy violet, Commitment amber), rationale card, key-value metadata table, and
 * Primary `✓ Confirm Link` button ALWAYS leftmost (`Confirm Link | Open Record | Dismiss`).
 * Zero hardcoded colors.
 */

import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LockAwareModal } from '@/auth/LockAwareModal';
import { Icons } from '@/components/Icon';
import {
    DeduplicateInboxLinkedEntities,
    type InboxLinkedEntity,
    type InboxSemanticLinkKind,
} from '@/inbox/inbox-triage-state';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Spacing, Type, type MobileColorPalette } from '@/theme/tokens';

export interface MobileConnectedRecordsSheetProps {
    readonly Visible: boolean;
    readonly Links: readonly InboxLinkedEntity[];
    readonly InitialSelectedRecordID?: string | null;
    readonly InitialSelectedEntityName?: string | null;
    readonly OnClose: () => void;
    readonly OnConfirmLink?: (link: InboxLinkedEntity) => void;
    readonly OnDismissLink?: (link: InboxLinkedEntity) => void;
    readonly OnOpenRecord?: (entityName: string, recordID: string) => void;
}

export function ResolveSemanticLinkColors(
    kind: InboxSemanticLinkKind | undefined,
    Colors: MobileColorPalette,
): { readonly Bg: string; readonly Border: string; readonly Text: string; readonly Kicker: string } {
    switch (kind) {
        case 'document':
            return {
                Bg: Colors.surface2,
                Border: Colors.agentResearch,
                Text: Colors.agentResearch,
                Kicker: 'GOVERNED POLICY / DOC',
            };
        case 'commitment':
            return {
                Bg: Colors.warnSoft,
                Border: Colors.agentAnalyst,
                Text: Colors.agentAnalyst,
                Kicker: 'COMMITMENT / FOLLOW-UP',
            };
        case 'entity':
        default:
            return {
                Bg: Colors.brandSoft,
                Border: Colors.brand,
                Text: Colors.brand,
                Kicker: 'CONNECTED ENTITY RECORD',
            };
    }
}

function buildLinkSelectionKey(link: Pick<InboxLinkedEntity, 'EntityName' | 'RecordID'>): string {
    return `${link.EntityName.trim().toLowerCase()}::${link.RecordID.trim().toLowerCase()}`;
}

function resolveInitialLinkKey(
    links: readonly InboxLinkedEntity[],
    initialRecordId: string | null | undefined,
    initialEntityName: string | null | undefined,
): string | null {
    if (initialRecordId) {
        const recLower = initialRecordId.trim().toLowerCase();
        const entLower = (initialEntityName ?? '').trim().toLowerCase();
        if (entLower) {
            const exact = links.find(
                (l) =>
                    l.EntityName.trim().toLowerCase() === entLower &&
                    l.RecordID.trim().toLowerCase() === recLower,
            );
            if (exact) return buildLinkSelectionKey(exact);
        }
        const byRecord = links.find((l) => l.RecordID.trim().toLowerCase() === recLower);
        if (byRecord) return buildLinkSelectionKey(byRecord);
    }
    return links[0] ? buildLinkSelectionKey(links[0]) : null;
}

export function MobileConnectedRecordsSheet({
    Visible,
    Links,
    InitialSelectedRecordID = null,
    InitialSelectedEntityName = null,
    OnClose,
    OnConfirmLink,
    OnDismissLink,
    OnOpenRecord,
}: MobileConnectedRecordsSheetProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);

    const activeLinks = useMemo(
        () => DeduplicateInboxLinkedEntities(Links).filter((l) => !l.Dismissed),
        [Links],
    );
    const [selectedLinkKey, setSelectedLinkKey] = useState<string | null>(() =>
        resolveInitialLinkKey(activeLinks, InitialSelectedRecordID, InitialSelectedEntityName),
    );
    const activeLinkKeysSignature = useMemo(
        () => activeLinks.map((l) => buildLinkSelectionKey(l)).join('|'),
        [activeLinks],
    );

    useEffect(() => {
        if (!Visible) return;
        setSelectedLinkKey(
            resolveInitialLinkKey(activeLinks, InitialSelectedRecordID, InitialSelectedEntityName),
        );
        // Only reset focus when the sheet opens or its initial target props change, not on Confirm/Dismiss re-renders.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [Visible, InitialSelectedRecordID, InitialSelectedEntityName]);

    useEffect(() => {
        if (!Visible || activeLinks.length === 0) return;
        setSelectedLinkKey((prev) =>
            prev && activeLinks.some((l) => buildLinkSelectionKey(l) === prev)
                ? prev
                : buildLinkSelectionKey(activeLinks[0]!),
        );
        // Re-anchor only when the set of active link keys actually changes (e.g. a record was dismissed).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [Visible, activeLinkKeysSignature]);

    if (!Visible) return null;

    const focused =
        activeLinks.find((l) => buildLinkSelectionKey(l) === selectedLinkKey) ?? activeLinks[0] ?? null;
    const tone = focused ? ResolveSemanticLinkColors(focused.SemanticKind, Colors) : null;

    return (
        <LockAwareModal
            visible={Visible}
            transparent
            animationType="slide"
            onRequestClose={OnClose}
            testID="mobile-connected-records-modal"
        >
            <View style={styles.backdrop}>
                <Pressable
                    style={styles.backdropDismiss}
                    onPress={OnClose}
                    accessibilityLabel="Close connected records sheet"
                />
                <View style={styles.sheet} testID="mobile-connected-records-sheet">
                    <View style={styles.handle} />
                    <View style={styles.topRow}>
                        <Text style={styles.sheetTitle}>
                            Connected Records ({activeLinks.length})
                        </Text>
                        <Pressable
                            testID="connected-sheet-close-btn"
                            accessibilityRole="button"
                            accessibilityLabel="Close"
                            onPress={OnClose}
                            style={styles.closeBtn}
                        >
                            <Icons.X size={17} color={Colors.ink2} />
                        </Pressable>
                    </View>

                    {activeLinks.length > 1 ? (
                        <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            style={styles.pillRail}
                            contentContainerStyle={styles.pillRailContent}
                        >
                            {activeLinks.map((link) => {
                                const linkTone = ResolveSemanticLinkColors(link.SemanticKind, Colors);
                                const key = buildLinkSelectionKey(link);
                                const selected = focused ? buildLinkSelectionKey(focused) === key : false;
                                return (
                                    <Pressable
                                        key={key}
                                        testID={`connected-pill-${link.RecordID}`}
                                        onPress={() => setSelectedLinkKey(key)}
                                        style={[
                                            styles.selectorPill,
                                            {
                                                backgroundColor: selected ? linkTone.Bg : Colors.surface2,
                                                borderColor: selected ? linkTone.Border : Colors.line2,
                                            },
                                        ]}
                                    >
                                        <Text
                                            style={[
                                                styles.selectorPillText,
                                                { color: selected ? linkTone.Text : Colors.ink2 },
                                            ]}
                                            numberOfLines={1}
                                        >
                                            {link.Confirmed ? '✓ ' : ''}
                                            {link.Label}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </ScrollView>
                    ) : null}

                    {focused && tone ? (
                        <View style={styles.detailCard} testID="connected-record-focus-card">
                            <Text style={[styles.kicker, { color: tone.Text }]}>{tone.Kicker}</Text>
                            <Text style={styles.focusTitle}>{focused.Label}</Text>
                            <Text style={styles.sourcePath}>
                                {focused.SourcePath ?? `${focused.EntityName} · ${focused.RecordID}`}
                            </Text>

                            {focused.Rationale ? (
                                <View style={styles.rationaleBox}>
                                    <Text style={styles.rationaleHeading}>
                                        WHY MJ LINKED THIS
                                        {focused.Confidence != null ? ` (${focused.Confidence}%)` : ''}
                                    </Text>
                                    <Text style={styles.rationaleCopy}>{focused.Rationale}</Text>
                                </View>
                            ) : null}

                            {focused.MetadataRows && focused.MetadataRows.length > 0 ? (
                                <View style={styles.metaTable}>
                                    {focused.MetadataRows.map((row) => (
                                        <View key={row.Label} style={styles.metaRow}>
                                            <Text style={styles.metaLabel}>{row.Label}</Text>
                                            <Text style={styles.metaValue}>{row.Value}</Text>
                                        </View>
                                    ))}
                                </View>
                            ) : null}

                            {/* Primary Action Button ALWAYS leftmost */}
                            <View style={styles.actionsRow} testID="connected-sheet-actions">
                                <Pressable
                                    testID="connected-sheet-confirm-btn"
                                    accessibilityRole="button"
                                    onPress={() => OnConfirmLink?.(focused)}
                                    style={[styles.btn, styles.btnPrimary]}
                                >
                                    <Icons.Check size={14} color={Colors.inverse} />
                                    <Text style={styles.btnPrimaryText}>
                                        {focused.Confirmed ? 'Confirmed' : 'Confirm Link'}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="connected-sheet-open-btn"
                                    accessibilityRole="button"
                                    onPress={() => {
                                        OnOpenRecord?.(focused.EntityName, focused.RecordID);
                                        OnClose();
                                    }}
                                    style={[styles.btn, styles.btnSecondary]}
                                >
                                    <Text style={styles.btnSecondaryText}>Open Record</Text>
                                </Pressable>
                                <Pressable
                                    testID="connected-sheet-dismiss-btn"
                                    accessibilityRole="button"
                                    onPress={() => OnDismissLink?.(focused)}
                                    style={[styles.btn, styles.btnGhost]}
                                >
                                    <Text style={styles.btnGhostText}>Dismiss</Text>
                                </Pressable>
                            </View>
                        </View>
                    ) : (
                        <View style={styles.emptyBox}>
                            <Text style={styles.emptyText}>No active connected records on this thread.</Text>
                        </View>
                    )}
                </View>
            </View>
        </LockAwareModal>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        backdrop: { flex: 1, justifyContent: 'flex-end', position: 'relative' },
        scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: Colors.ink, opacity: 0.42 },
        backdropDismiss: { flex: 1 },
        sheet: {
            zIndex: 2,
            backgroundColor: Colors.surface,
            borderTopLeftRadius: Radius.xl,
            borderTopRightRadius: Radius.xl,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            paddingBottom: Spacing.xl,
        },
        handle: {
            width: 38,
            height: 4,
            borderRadius: 2,
            backgroundColor: Colors.line3,
            alignSelf: 'center',
            marginTop: Spacing.sm,
            marginBottom: Spacing.xs,
        },
        topRow: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: Spacing.lg,
            paddingVertical: Spacing.sm,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line,
        },
        sheetTitle: { fontSize: 16, fontWeight: Type.bold, color: Colors.ink },
        closeBtn: {
            width: 30,
            height: 30,
            borderRadius: 15,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        pillRail: { maxHeight: 44, marginTop: Spacing.sm },
        pillRailContent: { paddingHorizontal: Spacing.lg, gap: Spacing.xs, alignItems: 'center' },
        selectorPill: {
            paddingHorizontal: 11,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            borderWidth: 1,
        },
        selectorPillText: { fontSize: 12.5, fontWeight: Type.semibold, maxWidth: 200 },
        detailCard: { padding: Spacing.lg, gap: Spacing.sm },
        kicker: { fontSize: 10.5, fontWeight: Type.bold, letterSpacing: 0.6 },
        focusTitle: { fontSize: 18, fontWeight: Type.bold, color: Colors.ink },
        sourcePath: { fontSize: 12.5, color: Colors.ink3 },
        rationaleBox: {
            backgroundColor: Colors.surface2,
            borderRadius: Radius.md,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: Spacing.md,
            gap: 4,
        },
        rationaleHeading: { fontSize: 10.5, fontWeight: Type.bold, color: Colors.ink3, letterSpacing: 0.5 },
        rationaleCopy: { fontSize: 13.5, color: Colors.ink2, lineHeight: 19 },
        metaTable: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line,
            paddingTop: Spacing.xs,
            gap: 6,
        },
        metaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.md },
        metaLabel: { fontSize: 12.5, color: Colors.ink3 },
        metaValue: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink },
        actionsRow: { flexDirection: 'row', gap: Spacing.xs, marginTop: Spacing.sm },
        btn: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
            paddingVertical: 11,
            paddingHorizontal: 12,
            borderRadius: Radius.md,
        },
        btnPrimary: { flex: 1.3, backgroundColor: Colors.brand },
        btnPrimaryText: { fontSize: 13.5, fontWeight: Type.semibold, color: Colors.inverse },
        btnSecondary: {
            flex: 1,
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line3,
        },
        btnSecondaryText: { fontSize: 13, fontWeight: Type.semibold, color: Colors.ink },
        btnGhost: { paddingHorizontal: 12, backgroundColor: Colors.surface2 },
        btnGhostText: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink2 },
        emptyBox: { padding: Spacing.xl, alignItems: 'center' },
        emptyText: { fontSize: 13.5, color: Colors.ink3 },
    });
