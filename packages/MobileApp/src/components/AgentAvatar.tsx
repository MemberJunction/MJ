import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { IsSafeMobileLogoUrl } from '@/brand/runtime-brand-hydration';
import type { ConversationParticipantAgent } from '@/data/types';
import { UseTheme } from '@/theme/ThemeContext';
import { ColorForAgent } from '@/theme/tokens';
import { Icons } from './Icon';

// MJ stores Font Awesome classes. Use native equivalents where the app has a glyph.
const agentIcons = new Map([
    ['fa-robot', Icons.Robot],
    ['fa-user', Icons.User],
    ['fa-user-tie', Icons.User],
    ['fa-users', Icons.Users],
    ['fa-brain', Icons.Sparkle],
    ['fa-wand-magic-sparkles', Icons.Sparkle],
    ['fa-star', Icons.Star],
    ['fa-comments', Icons.MessageSquare],
    ['fa-database', Icons.Database],
    ['fa-calendar', Icons.Calendar],
    ['fa-magnifying-glass', Icons.Search],
]);

/** The same identity is used for live turns, saved replies and participant stacks. */
export function AgentAvatar({ agent, size }: { agent: ConversationParticipantAgent; size: number }) {
    const { Colors } = UseTheme();
    const [failedUri, setFailedUri] = useState<string>();
    const uri = agent.LogoURL?.trim();
    const Icon = agent.IconClass?.split(/\s+/).map(token => agentIcons.get(token)).find(Boolean);
    const dimensions = { width: size, height: size, borderRadius: size / 2 };
    if (uri && uri !== failedUri && /^(https:\/\/|data:image\/)/i.test(uri) && IsSafeMobileLogoUrl(uri)) {
        return <Image source={{ uri }} style={dimensions} resizeMode="cover" onError={() => setFailedUri(uri)} />;
    }
    const backgroundColor = agent.name ? ColorForAgent(agent.name, Colors) : agent.color;
    return (
        <View style={[styles.disc, dimensions, { backgroundColor }]}>
            {Icon ? <Icon size={size * 0.65} color={Colors.inverse} /> : (
                <Text style={{ color: Colors.inverse, fontWeight: '700', fontSize: size * 0.44 }}>{agent.initial}</Text>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    disc: { alignItems: 'center', justifyContent: 'center' },
});
