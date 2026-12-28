import { useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Icons } from '@/components/Icon';
import {
    ParseAgentProgress,
    type ProgressInlineRun,
} from '@/chat/progress/progress-parser';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Props for {@link AgentProgressCard}. */
export interface AgentProgressCardProps {
    /** Raw live progress status string from the streaming or agent-run callback. */
    readonly Message: string | null | undefined;
    /** Optional responding agent display name (e.g. "Pepper"). */
    readonly AgentName?: string | null;
    /** Optional initial expanded state (defaults to true so live tool calls are visible). */
    readonly DefaultExpanded?: boolean;
}

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

/**
 * Sleek collapsible progress & tool-execution status card for live agent runs.
 *
 * Parses structured action updates (action names + key/value parameters) and inline
 * Markdown into crisp native rows and parameter chips — eliminating raw `**` and
 * backticks from the chat thread.
 */
export function AgentProgressCard({
    Message,
    AgentName,
    DefaultExpanded = true,
}: AgentProgressCardProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const parsed = useMemo(() => ParseAgentProgress(Message), [Message]);
    const hasExpandableDetails = parsed.Actions.length > 0 || parsed.DetailRuns.length > 0;
    const [expanded, setExpanded] = useState(DefaultExpanded);

    const headerLabel = parsed.Actions.length > 0
        ? parsed.Headline
        : AgentName
            ? `${AgentName} is working`
            : 'Working…';

    return (
        <View style={styles.card} testID="agent-progress-card">
            <Pressable
                style={styles.header}
                disabled={!hasExpandableDetails}
                accessibilityRole={hasExpandableDetails ? 'button' : undefined}
                accessibilityLabel={
                    hasExpandableDetails
                        ? `${headerLabel}. Tap to ${expanded ? 'collapse' : 'expand'} details.`
                        : headerLabel
                }
                onPress={() => hasExpandableDetails && setExpanded((prev) => !prev)}
            >
                <View style={styles.spinnerBadge}>
                    <ActivityIndicator size="small" color={Colors.brand} />
                </View>
                <View style={styles.headerBody}>
                    <Text style={styles.headerTitle} numberOfLines={2}>
                        {parsed.Actions.length > 0 ? (
                            renderRuns(parsed.HeadlineRuns, styles)
                        ) : (
                            headerLabel
                        )}
                    </Text>
                    {parsed.Actions.length === 0 && Message && parsed.Headline !== 'Working…' ? (
                        <Text style={styles.singleLineSub} numberOfLines={3}>
                            {renderRuns(parsed.HeadlineRuns, styles)}
                        </Text>
                    ) : null}
                </View>
                {hasExpandableDetails ? (
                    <View style={styles.chevronPill}>
                        {expanded ? (
                            <Icons.ChevronUp size={15} color={Colors.ink3} strokeWidth={2.2} />
                        ) : (
                            <Icons.ChevronDown size={15} color={Colors.ink3} strokeWidth={2.2} />
                        )}
                    </View>
                ) : null}
            </Pressable>

            {hasExpandableDetails && expanded ? (
                <View style={styles.details}>
                    {parsed.Actions.map((action, idx) => (
                        <View
                            key={`${action.Index}-${action.Name}-${idx}`}
                            style={[styles.actionRow, idx > 0 && styles.actionRowDivider]}
                        >
                            <View style={styles.actionHeader}>
                                <View style={styles.actionIndex}>
                                    <Text style={styles.actionIndexText}>{action.Index}</Text>
                                </View>
                                <Text style={styles.actionName} numberOfLines={2}>
                                    {action.Name}
                                </Text>
                            </View>
                            {action.Params.length > 0 ? (
                                <View style={styles.paramsWrap}>
                                    {action.Params.map((param, pIdx) => (
                                        <View key={`${param.Key}-${pIdx}`} style={styles.paramChip}>
                                            <Text style={styles.paramKey}>{param.Key}</Text>
                                            <Text style={styles.paramVal} numberOfLines={1}>
                                                {param.Value}
                                            </Text>
                                        </View>
                                    ))}
                                </View>
                            ) : null}
                        </View>
                    ))}
                    {parsed.DetailRuns.map((runs, dIdx) => (
                        <Text key={`detail-${dIdx}`} style={styles.detailLine}>
                            {renderRuns(runs, styles)}
                        </Text>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

type ProgressStyles = ReturnType<typeof createStyles>;

function renderRuns(runs: readonly ProgressInlineRun[], styles: ProgressStyles): React.ReactNode {
    return runs.map((run, idx) => {
        if (run.Kind === 'bold') {
            return (
                <Text key={idx} style={styles.runBold}>
                    {run.Text}
                </Text>
            );
        }
        if (run.Kind === 'code') {
            return (
                <Text key={idx} style={styles.runCode}>
                    {` ${run.Text} `}
                </Text>
            );
        }
        return run.Text;
    });
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        card: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: 1,
            borderColor: Colors.line2,
            overflow: 'hidden',
            marginTop: 4,
            ...Shadow.card,
        },
        header: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 13,
            paddingVertical: 11,
        },
        spinnerBadge: {
            width: 28,
            height: 28,
            borderRadius: 14,
            backgroundColor: Colors.brandSoft,
            alignItems: 'center',
            justifyContent: 'center',
        },
        headerBody: {
            flex: 1,
            gap: 2,
        },
        headerTitle: {
            fontSize: 13.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
            lineHeight: 19,
        },
        singleLineSub: {
            fontSize: 12.5,
            color: Colors.ink2,
            lineHeight: 18,
        },
        chevronPill: {
            width: 26,
            height: 26,
            borderRadius: 13,
            backgroundColor: Colors.surface2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        details: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
            backgroundColor: Colors.bg,
            paddingHorizontal: 12,
            paddingVertical: 8,
            gap: 8,
        },
        actionRow: {
            gap: 7,
            paddingVertical: 4,
        },
        actionRowDivider: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
            paddingTop: 10,
        },
        actionHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
        },
        actionIndex: {
            width: 20,
            height: 20,
            borderRadius: 10,
            backgroundColor: Colors.brandSoft,
            alignItems: 'center',
            justifyContent: 'center',
        },
        actionIndexText: {
            fontSize: 11,
            fontWeight: Type.bold,
            color: Colors.brand,
        },
        actionName: {
            flex: 1,
            fontSize: 13.5,
            fontWeight: Type.semibold,
            color: Colors.ink,
            lineHeight: 18,
        },
        paramsWrap: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 6,
            paddingLeft: 28,
        },
        paramChip: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.sm,
            paddingHorizontal: 8,
            paddingVertical: 4,
            maxWidth: '100%',
        },
        paramKey: {
            fontSize: 11,
            fontWeight: Type.semibold,
            color: Colors.ink3,
        },
        paramVal: {
            fontSize: 11.5,
            fontFamily: MONO_FONT,
            color: Colors.ink,
            flexShrink: 1,
        },
        detailLine: {
            fontSize: 12.5,
            color: Colors.ink2,
            lineHeight: 18,
            paddingVertical: 2,
        },
        runBold: {
            fontWeight: Type.bold,
            color: Colors.ink,
        },
        runCode: {
            fontFamily: MONO_FONT,
            fontSize: 12,
            color: Colors.brand,
            backgroundColor: Colors.surface2,
        },
    });
