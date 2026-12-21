/**
 * Overlapping avatar stack that visualizes which agents took part in a
 * conversation. Purely presentational — it derives every dimension from `size`
 * and renders each agent's `initial` on a disc tinted with its `color`.
 */
import { StyleSheet, Text, View } from 'react-native';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { ColorForAgent, type MobileColorPalette } from '@/theme/tokens';
import type { ConversationParticipantAgent } from '@/data/types';

/** Props for {@link AgentAvatarStack}. */
type Props = {
    /** Agents to render, left-to-right; each supplies `id`, `color`, and `initial`. */
    agents: ConversationParticipantAgent[];
    /** Diameter of each avatar disc. Default 30. */
    size?: number;
    /** Border color of each avatar (matches the surface it sits on). Default page bg. */
    borderColor?: string;
};

/**
 * Stacked, slightly-overlapping circle avatars for the agents that participated
 * in a conversation. Used in the conversation list and the chat thread header
 * to make multi-agent threads visually obvious without forcing the data model
 * into a one-agent-per-thread shape.
 */
export function AgentAvatarStack({ agents, size = 30, borderColor }: Props) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const effectiveBorderColor = borderColor ?? Colors.bg;
    // All spacing/typography derive from `size` so the stack scales as one unit.
    const overlap = Math.round(size * 0.32);
    const fontSize = Math.round(size * 0.36);
    const borderWidth = Math.max(1.5, Math.round(size * 0.06));

    return (
        <View style={[styles.row, { height: size, width: size + (agents.length - 1) * (size - overlap) }]}>
            {agents.map((agent, idx) => (
                <View
                    key={agent.id}
                    style={[
                        styles.disc,
                        {
                            width: size,
                            height: size,
                            borderRadius: size / 2,
                            backgroundColor: agent.name ? ColorForAgent(agent.name, Colors) : agent.color,
                            borderColor: effectiveBorderColor,
                            borderWidth,
                            left: idx * (size - overlap),
                            zIndex: agents.length - idx,
                        },
                    ]}
                >
                    <Text style={[styles.initial, { fontSize }]}>{agent.initial}</Text>
                </View>
            ))}
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    row: { position: 'relative' },
    disc: {
        position: 'absolute',
        top: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    initial: {
        color: Colors.inverse,
        fontWeight: '700',
    },
});
