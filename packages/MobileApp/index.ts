/**
 * Custom Expo entry point that registers module-scope background notification tasks
 * BEFORE handing off to `expo-router/entry`.
 *
 * Required for Android headless wakes when the app is killed: `expo-router/entry`
 * evaluates `app/_layout.tsx` only when `ExpoRoot` mounts, whereas `expo-task-manager`
 * launches a headless JS context without mounting React views.
 */
import './src/data/services/background-notification-task';
import 'expo-router/entry';
