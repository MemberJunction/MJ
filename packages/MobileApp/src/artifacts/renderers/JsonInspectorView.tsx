/**
 * @fileoverview Structured collapsible JSON Inspector with a `Structured` | `Raw JSON` toggle.
 *
 * Used ONLY when an artifact genuinely IS arbitrary key-value JSON with no richer domain
 * viewer (Docs, Sheets, Slides, Diagrams, Charts, Data, User Views, HTML). Replaces the old
 * raw-JSON wall with formatted human-readable labels, collapsible nested groups, type pills,
 * and an opt-in Raw JSON tab with 1-click Copy.
 */

import { useCallback, useMemo, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Icons } from '@/components/Icon';
import { HighlightCode } from '@/components/markdown/highlight';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link JsonInspectorView}. */
export interface JsonInspectorViewProps {
    readonly Value: unknown;
    readonly RawJson?: string;
}

const MAX_INITIAL_DEPTH = 1; // Auto-expands top-level fields while keeping deep nested branches collapsible
const MAX_VISIBLE_ARRAY_ITEMS = 50; // Caps rendered items per array node to keep mobile inspection responsive

/** Turns camelCase / PascalCase / snake_case JSON keys into readable labels. */
export function FormatJsonKeyLabel(key: string): string {
    return key
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^./, (c) => c.toUpperCase());
}

function summarizeContainer(val: unknown): string {
    if (Array.isArray(val)) return `${val.length} item${val.length === 1 ? '' : 's'}`;
    if (typeof val === 'object' && val !== null) {
        const count = Object.keys(val).length;
        return `${count} field${count === 1 ? '' : 's'}`;
    }
    return '';
}

function PrimitiveValue({ Value }: { readonly Value: unknown }) {
    const styles = UseThemedStyles(createStyles);

    if (Value === null || Value === undefined) {
        return <Text style={styles.nullVal}>—</Text>;
    }
    if (typeof Value === 'boolean') {
        return (
            <View style={[styles.boolPill, Value ? styles.boolTrue : styles.boolFalse]}>
                <Text style={[styles.boolText, Value ? styles.boolTextTrue : styles.boolTextFalse]}>
                    {Value ? 'Yes' : 'No'}
                </Text>
            </View>
        );
    }
    if (typeof Value === 'number') {
        return (
            <Text style={styles.numVal} selectable>
                {Number.isInteger(Value) ? Value.toLocaleString() : String(Value)}
            </Text>
        );
    }
    const str = String(Value);
    if (/^https?:\/\/\S+$/i.test(str.trim())) {
        const url = str.trim();
        return (
            <Text
                style={styles.linkVal}
                numberOfLines={1}
                ellipsizeMode="middle"
                onPress={() => {
                    Linking.openURL(url).catch(() => undefined);
                }}
            >
                {url}
            </Text>
        );
    }
    return (
        <Text style={styles.strVal} selectable>
            {str}
        </Text>
    );
}

function JsonNodeBranch({
    Label,
    Value,
    Depth,
}: {
    readonly Label: string;
    readonly Value: unknown;
    readonly Depth: number;
}) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const isContainer = typeof Value === 'object' && Value !== null;
    const [expanded, setExpanded] = useState(Depth < MAX_INITIAL_DEPTH);

    if (!isContainer) {
        return (
            <View style={styles.kvRow}>
                <Text style={styles.kvKey} numberOfLines={2}>
                    {Label}
                </Text>
                <View style={styles.kvValWrap}>
                    <PrimitiveValue Value={Value} />
                </View>
            </View>
        );
    }

    const entries: Array<[string, unknown]> = Array.isArray(Value)
        ? Value.slice(0, MAX_VISIBLE_ARRAY_ITEMS).map((item, idx) => [`#${idx + 1}`, item])
        : Object.entries(Value as Record<string, unknown>);
    const truncatedCount = Array.isArray(Value) && Value.length > MAX_VISIBLE_ARRAY_ITEMS ? Value.length - MAX_VISIBLE_ARRAY_ITEMS : 0;

    return (
        <View style={styles.branch}>
            <Pressable
                testID={`json-branch-${Label}`}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() => setExpanded((v) => !v)}
                style={styles.branchHeader}
            >
                {expanded ? (
                    <Icons.ChevronDown size={14} color={Colors.ink3} />
                ) : (
                    <Icons.ChevronRight size={14} color={Colors.ink3} />
                )}
                <Text style={styles.branchLabel} numberOfLines={1}>
                    {Label}
                </Text>
                <View style={styles.countPill}>
                    <Text style={styles.countPillText}>{summarizeContainer(Value)}</Text>
                </View>
            </Pressable>
            {expanded ? (
                <View style={styles.branchChildren}>
                    {entries.length === 0 ? (
                        <Text style={styles.emptyBranch}>Empty</Text>
                    ) : (
                        entries.map(([k, v]) => (
                            <JsonNodeBranch
                                key={k}
                                Label={Array.isArray(Value) ? k : FormatJsonKeyLabel(k)}
                                Value={v}
                                Depth={Depth + 1}
                            />
                        ))
                    )}
                    {truncatedCount > 0 ? (
                        <Text style={styles.emptyBranch}>+ {truncatedCount} more items (view Raw JSON for full array)</Text>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

/**
 * Renders arbitrary structured JSON cleanly with a `Structured` | `Raw JSON` toggle.
 */
export function JsonInspectorView({ Value, RawJson }: JsonInspectorViewProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [mode, setMode] = useState<'structured' | 'raw'>('structured');
    const [copied, setCopied] = useState(false);

    const formattedRaw = useMemo(() => {
        if (Value !== undefined) {
            try {
                return JSON.stringify(Value, null, 2);
            } catch {
                // Fall back to RawJson below
            }
        }
        return RawJson ?? '';
    }, [Value, RawJson]);

    const handleCopy = useCallback(async () => {
        try {
            await Clipboard.setStringAsync(formattedRaw);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {
            // Non-fatal clipboard failure.
        }
    }, [formattedRaw]);

    const topEntries: Array<[string, unknown]> = useMemo(() => {
        if (Array.isArray(Value)) {
            return Value.slice(0, MAX_VISIBLE_ARRAY_ITEMS).map((item, idx) => [`Item ${idx + 1}`, item]);
        }
        if (typeof Value === 'object' && Value !== null) {
            return Object.entries(Value as Record<string, unknown>);
        }
        return [];
    }, [Value]);

    return (
        <View style={styles.root} testID="artifact-json-inspector">
            <View style={styles.toolbar}>
                <View style={styles.segmented} accessibilityRole="tablist">
                    <Pressable
                        testID="json-mode-structured"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: mode === 'structured' }}
                        onPress={() => setMode('structured')}
                        style={[styles.segBtn, mode === 'structured' && styles.segBtnActive]}
                    >
                        <Text style={[styles.segText, mode === 'structured' && styles.segTextActive]}>
                            Structured
                        </Text>
                    </Pressable>
                    <Pressable
                        testID="json-mode-raw"
                        accessibilityRole="tab"
                        accessibilityState={{ selected: mode === 'raw' }}
                        onPress={() => setMode('raw')}
                        style={[styles.segBtn, mode === 'raw' && styles.segBtnActive]}
                    >
                        <Text style={[styles.segText, mode === 'raw' && styles.segTextActive]}>Raw JSON</Text>
                    </Pressable>
                </View>

                <Pressable
                    testID="artifact-code-copy-btn"
                    accessibilityRole="button"
                    onPress={() => void handleCopy()}
                    style={styles.copyBtn}
                >
                    {copied ? (
                        <Icons.Check size={13} color={Colors.positive} strokeWidth={2.4} />
                    ) : (
                        <Icons.Copy size={13} color={Colors.ink2} strokeWidth={2} />
                    )}
                    <Text style={[styles.copyText, copied && { color: Colors.positive }]}>
                        {copied ? 'Copied' : 'Copy'}
                    </Text>
                </Pressable>
            </View>

            {mode === 'structured' ? (
                <View style={styles.card} testID="json-structured-tree">
                    <View style={styles.cardHeader}>
                        <Text style={styles.cardHeaderTitle}>DETAILS</Text>
                        <Text style={styles.cardHeaderMeta}>{summarizeContainer(Value)}</Text>
                    </View>
                    {topEntries.length === 0 ? (
                        <Text style={styles.emptyBranch}>No fields to display.</Text>
                    ) : (
                        topEntries.map(([k, v]) => (
                            <JsonNodeBranch
                                key={k}
                                Label={Array.isArray(Value) ? k : FormatJsonKeyLabel(k)}
                                Value={v}
                                Depth={0}
                            />
                        ))
                    )}
                </View>
            ) : (
                <View style={styles.rawCard} testID="json-raw-view">
                    <ScrollView horizontal directionalLockEnabled nestedScrollEnabled showsHorizontalScrollIndicator>
                        <Text style={styles.rawCode} selectable>
                            {HighlightCode(formattedRaw, 'json', Colors).map((run, i) => (
                                <Text key={i} style={{ color: run.Color }}>
                                    {run.Text}
                                </Text>
                            ))}
                        </Text>
                    </ScrollView>
                </View>
            )}
        </View>
    );
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        root: { gap: 10 },
        toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        segmented: {
            flexDirection: 'row',
            backgroundColor: Colors.surface2,
            borderRadius: Radius.pill,
            padding: 3,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        segBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: Radius.pill },
        segBtnActive: { backgroundColor: Colors.brand },
        segText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.ink2 },
        segTextActive: { color: Colors.inverse },
        copyBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        copyText: { fontSize: 12, fontWeight: Type.semibold, color: Colors.ink2 },

        card: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            padding: 14,
            gap: 4,
            overflow: 'hidden',
            ...Shadow.card,
        },
        cardHeader: {
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingBottom: 6,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
            marginBottom: 4,
        },
        cardHeaderTitle: { fontSize: 11, fontWeight: Type.bold, letterSpacing: 0.9, color: Colors.ink3 },
        cardHeaderMeta: { fontSize: 11.5, color: Colors.ink3 },

        kvRow: {
            flexDirection: 'row',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
            paddingVertical: 7,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line,
        },
        kvKey: { fontSize: 13, fontWeight: Type.medium, color: Colors.ink3, maxWidth: '42%', flexShrink: 0 },
        kvValWrap: { flex: 1, minWidth: 0, alignItems: 'flex-end', overflow: 'hidden' },
        strVal: { fontSize: 13.5, color: Colors.ink, textAlign: 'right', lineHeight: 19, maxWidth: '100%', flexShrink: 1 },
        numVal: { fontFamily: MONO_FONT, fontSize: 13, fontWeight: Type.semibold, color: Colors.brand, textAlign: 'right' },
        nullVal: { fontSize: 13, color: Colors.ink3 },
        linkVal: { fontSize: 13, color: Colors.brand, textDecorationLine: 'underline', textAlign: 'right', maxWidth: '100%', flexShrink: 1 },
        boolPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: Radius.pill },
        boolTrue: { backgroundColor: Colors.positiveSoft },
        boolFalse: { backgroundColor: Colors.surface2 },
        boolText: { fontSize: 11.5, fontWeight: Type.semibold },
        boolTextTrue: { color: Colors.positive },
        boolTextFalse: { color: Colors.ink3 },

        branch: {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line,
            paddingVertical: 4,
        },
        branchHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingVertical: 5,
        },
        branchLabel: { flex: 1, fontSize: 13.5, fontWeight: Type.semibold, color: Colors.ink },
        countPill: {
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface2,
        },
        countPillText: { fontSize: 11, fontWeight: Type.medium, color: Colors.ink3 },
        branchChildren: {
            paddingLeft: 14,
            borderLeftWidth: 2,
            borderLeftColor: Colors.line2,
            marginLeft: 5,
            marginBottom: 4,
        },
        emptyBranch: { fontSize: 12.5, color: Colors.ink3, paddingVertical: 6 },

        rawCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
        },
        rawCode: {
            fontFamily: MONO_FONT,
            fontSize: 12.5,
            color: Colors.ink,
            padding: 14,
            lineHeight: 19,
        },
    });
