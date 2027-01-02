/**
 * @fileoverview Renders actionable command buttons (`OpenView`, `OpenRecord`, `OpenApp`,
 * `open:url`, etc.) beneath an assistant message in Mobile Chat.
 */

import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import type { ActionableCommand } from '@memberjunction/ai-core-plus';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Type, type MobileColorPalette } from '@/theme/tokens';
import {
    GetActionableCommandIcon,
    GetActionableCommandLabel,
    GetActionableCommandVariant,
    GetComposeEmailRecipientsHint,
    ResolveMobileActionableCommandTarget,
    type MobileCommandActionTarget,
} from './actionable-commands';

/** Props for {@link ActionableCommandsBar}. */
export interface ActionableCommandsBarProps {
    /** Parsed actionable commands attached to the message. */
    readonly Commands: readonly ActionableCommand[];
    /** Optional callback when a command opens an artifact (opens the in-chat sheet modal). */
    readonly OnOpenArtifact?: (artifactId: string, source: 'artifact' | 'conversation-artifact', versionId?: string | null) => void;
    /** Disables buttons while an agent turn is actively sending. */
    readonly Disabled?: boolean;
}

/**
 * Renders tappable buttons for `MJ: Conversation Details.ActionableCommands` so prompts such as
 * "Click the button below to jump straight into it!" open the target View, Record, Query,
 * Dashboard, Artifact, App, or URL directly in MobileApp.
 */
export function ActionableCommandsBar({ Commands, OnOpenArtifact, Disabled = false }: ActionableCommandsBarProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [notice, setNotice] = useState<string | null>(null);

    if (Commands.length === 0) {
        return null;
    }

    const executeCommand = (command: ActionableCommand): void => {
        setNotice(null);
        const target: MobileCommandActionTarget = ResolveMobileActionableCommandTarget(command);
        switch (target.Kind) {
            case 'route':
                if (target.Params) {
                    router.push({ pathname: target.Pathname, params: target.Params } as Parameters<typeof router.push>[0]);
                } else {
                    router.push(target.Pathname as Parameters<typeof router.push>[0]);
                }
                return;
            case 'artifact':
                if (OnOpenArtifact) {
                    OnOpenArtifact(target.ArtifactID, target.Source, target.ArtifactVersionID);
                } else {
                    router.push({
                        pathname: '/artifact/[id]',
                        params: {
                            id: target.ArtifactID,
                            source: target.Source,
                            ...(target.ArtifactVersionID ? { versionId: target.ArtifactVersionID } : {}),
                        },
                    });
                }
                return;
            case 'url':
            case 'mailto':
                Linking.openURL(target.Url).catch(() => {
                    setNotice('Could not open link on this device.');
                });
                return;
            case 'unsupported':
                setNotice(target.Reason);
                return;
        }
    };

    return (
        <View style={styles.wrap} testID="actionable-commands-bar">
            <View style={styles.row}>
                {Commands.map((cmd, idx) => {
                    const label = GetActionableCommandLabel(cmd);
                    const variant = GetActionableCommandVariant(cmd);
                    const iconName = GetActionableCommandIcon(cmd);
                    const Glyph = Icons[iconName];
                    const recipientsHint = GetComposeEmailRecipientsHint(cmd);
                    const isPrimary = variant === 'primary';
                    const iconColor = isPrimary ? Colors.inverse : Colors.brand;

                    return (
                        <View key={`${cmd.type}-${idx}`} style={styles.cmdWrap}>
                            <Pressable
                                testID={`actionable-cmd-${idx}`}
                                disabled={Disabled}
                                accessibilityRole="button"
                                accessibilityLabel={label}
                                style={({ pressed }) => [
                                    styles.btn,
                                    isPrimary ? styles.btnPrimary : variant === 'outline' ? styles.btnOutline : styles.btnSecondary,
                                    pressed && styles.btnPressed,
                                    Disabled && styles.btnDisabled,
                                ]}
                                onPress={() => executeCommand(cmd)}
                            >
                                <Glyph size={14} color={iconColor} strokeWidth={2.2} />
                                <Text
                                    style={[
                                        styles.btnText,
                                        isPrimary ? styles.btnTextPrimary : styles.btnTextOutline,
                                    ]}
                                    numberOfLines={1}
                                >
                                    {label}
                                </Text>
                                <Icons.ChevronRight size={13} color={iconColor} strokeWidth={2.4} />
                            </Pressable>
                            {recipientsHint ? (
                                <Text style={styles.recipientHint} numberOfLines={2}>
                                    {recipientsHint}
                                </Text>
                            ) : null}
                        </View>
                    );
                })}
            </View>
            {notice ? (
                <Text style={styles.notice} accessibilityRole="alert">
                    {notice}
                </Text>
            ) : null}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        wrap: {
            marginTop: 10,
            gap: 6,
        },
        row: {
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 8,
        },
        cmdWrap: {
            maxWidth: '100%',
            gap: 3,
        },
        btn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            paddingHorizontal: 13,
            paddingVertical: 9,
            borderRadius: Radius.lg,
            maxWidth: '100%',
        },
        btnPrimary: {
            backgroundColor: Colors.brand,
        },
        btnOutline: {
            backgroundColor: Colors.surface,
            borderWidth: 1,
            borderColor: Colors.brand,
        },
        btnSecondary: {
            backgroundColor: Colors.surface2,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        btnPressed: {
            opacity: 0.82,
        },
        btnDisabled: {
            opacity: 0.5,
        },
        btnText: {
            fontSize: 13.5,
            fontWeight: Type.semibold,
            flexShrink: 1,
        },
        btnTextPrimary: {
            color: Colors.inverse,
        },
        btnTextOutline: {
            color: Colors.brand,
        },
        recipientHint: {
            fontSize: 11.5,
            color: Colors.ink3,
            paddingHorizontal: 4,
        },
        notice: {
            fontSize: 12,
            color: Colors.ink3,
            paddingHorizontal: 2,
        },
    });
