import { Stack } from 'expo-router';
import { UseTheme } from '@/theme/ThemeContext';

export default function AppsTabLayout() {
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
