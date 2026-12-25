import { Stack } from 'expo-router';
import { UseTheme } from '@/theme/ThemeContext';

/**
 * Dedicated tab-group stack for plugin-contributed surfaces (`/plugin/[slug]`).
 * Hosting plugin screens outside `(home)` ensures switching from a plugin tab to
 * another tab and then tapping Home ALWAYS lands cleanly on the Home index.
 */
export default function PluginsTabLayout() {
    const { Colors } = UseTheme();
    return (
        <Stack
            screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: Colors.bg },
                animation: 'slide_from_right',
            }}
        />
    );
}
