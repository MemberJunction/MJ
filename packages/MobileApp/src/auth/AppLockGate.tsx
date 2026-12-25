/**
 * Biometric app-lock gate (P2.4).
 *
 * Wraps the app's navigation stack. While the lock is engaged it keeps `children`
 * mounted underneath an opaque full-screen {@link LockScreen} overlay so long-lived
 * in-memory screens (such as active meeting notes) are never discarded when locking
 * the device or switching apps. Underlying content is non-interactive and hidden
 * from assistive technology, Android hardware Back is intercepted while locked, and
 * {@link UseIsAppLocked} and {@link LockAwareModal} make every app modal yield until unlock.
 */
import { useEffect, type ReactNode } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppLockContext } from '@/auth/app-lock-context';
import { FormatAppLockTitle } from '@/auth/app-lock-copy';
import { UseAppLock } from '@/auth/useAppLock';
import { Icons } from '@/components/Icon';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/** Stacking elevation placing the lock screen above all mounted in-tree content. */
const LOCK_OVERLAY_Z_INDEX = 9999; // Full-screen lock overlay layer above mounted navigation stack

/**
 * Keeps `children` mounted at all times and covers them with an opaque full-screen
 * {@link LockScreen} overlay whenever the biometric app lock is engaged.
 *
 * @param props.children The app content to protect (the router stack).
 */
export function AppLockGate({ children }: { children: ReactNode }) {
    const { BrandDisplayName } = UseTheme();
    const { State: state, Unlock: unlock } = UseAppLock(BrandDisplayName);
    const styles = UseThemedStyles(createStyles);
    const isLocked = state !== 'unlocked';

    useEffect(() => {
        if (!isLocked || typeof BackHandler?.addEventListener !== 'function') {
            return undefined;
        }
        const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
        return () => sub.remove();
    }, [isLocked]);

    return (
        <AppLockContext.Provider value={isLocked}>
            <View style={styles.container}>
                <View
                    testID="app-lock-content"
                    style={styles.content}
                    pointerEvents={isLocked ? 'none' : 'auto'}
                    importantForAccessibility={isLocked ? 'no-hide-descendants' : 'auto'}
                    accessibilityElementsHidden={isLocked}
                >
                    {children}
                </View>
                {isLocked ? (
                    <View
                        testID="app-lock-overlay"
                        style={styles.overlay}
                        accessibilityViewIsModal
                    >
                        <LockScreen authenticating={state === 'authenticating'} onUnlock={() => void unlock()} />
                    </View>
                ) : null}
            </View>
        </AppLockContext.Provider>
    );
}

/**
 * Minimal lock screen: brand mark, a short prompt, and an Unlock button that
 * re-triggers the biometric prompt. Shows a spinner while a prompt is in flight.
 *
 * @param props.authenticating Whether a biometric prompt is currently showing.
 * @param props.onUnlock Invoked when the user taps Unlock.
 */
function LockScreen({ authenticating, onUnlock }: { authenticating: boolean; onUnlock: () => void }) {
    const { Colors, BrandDisplayName } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const lockTitle = FormatAppLockTitle(BrandDisplayName);
    return (
        <View style={styles.root}>
            <View style={styles.badge}>
                <Icons.Pin size={30} color={Colors.brand} />
            </View>
            <Text style={styles.title}>{lockTitle}</Text>
            <Text style={styles.sub}>Authenticate to continue</Text>

            <Pressable style={styles.unlockBtn} onPress={onUnlock} disabled={authenticating}>
                {authenticating ? (
                    <ActivityIndicator color={Colors.inverse} />
                ) : (
                    <Text style={styles.unlockText}>Unlock</Text>
                )}
            </Pressable>
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) => StyleSheet.create({
    container: { flex: 1 },
    content: { flex: 1 },
    overlay: {
        ...StyleSheet.absoluteFillObject,
        zIndex: LOCK_OVERLAY_Z_INDEX,
        elevation: LOCK_OVERLAY_Z_INDEX,
        backgroundColor: Colors.bg,
    },
    root: { flex: 1, backgroundColor: Colors.bg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
    badge: {
        width: 72,
        height: 72,
        borderRadius: 36,
        backgroundColor: Colors.brandSoft,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 20,
    },
    title: { fontSize: Type.title, fontWeight: Type.bold, color: Colors.ink, letterSpacing: -0.3 },
    sub: { fontSize: Type.body, color: Colors.ink3, marginTop: 6 },
    unlockBtn: {
        marginTop: 28,
        minWidth: 180,
        height: 50,
        borderRadius: Radius.pill,
        backgroundColor: Colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
        ...Shadow.card,
    },
    unlockText: { fontSize: Type.bodyLarge, fontWeight: Type.semibold, color: Colors.inverse },
});
