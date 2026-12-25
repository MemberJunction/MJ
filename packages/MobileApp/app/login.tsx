import { router, type Href } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
    ActivityIndicator,
    Image,
    KeyboardAvoidingView,
    Linking,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TextInput,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
    GetAppleSignInHandler,
    GetOidcSignInHandler,
    ResolveLegalLinkUrl,
    ResolveLoginAuthOptions,
    ResolveLoginTagline,
    ResolveNoProviderNoticeCopy,
    ShouldShowDeveloperOptions,
    ValidateServerSwitchUrl,
    type LoginAuthButtonOption,
} from '@/auth/auth-provider-catalog';
import { LockAwareModal } from '@/auth/LockAwareModal';
import { useAuth0Auth } from '@/auth/useAuth0Auth';
import { useMsalAuth } from '@/auth/useMsalAuth';
import { Icons } from '@/components/Icon';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import {
    RunWhenRootStackReady,
    UseOptionalNavigationContainerRef,
} from '@/navigation/plugin-deep-link-dispatcher';
import {
    BuildExpoRouterHrefForPluginMatch,
    PluginDeepLinkCoordinator,
} from '@/navigation/plugin-deep-link-matcher';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { useMJ } from '@/providers/mj-provider';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, Shadow, Type, type MobileColorPalette } from '@/theme/tokens';

/**
 * Sign-in screen — supports both Decision D2 Tier 1 Container (`allowServerSwitching: true`)
 * and Tier 3 Branded Client Store (`allowServerSwitching: false`) builds.
 *
 * - Dynamically renders discovered `GET /auth/providers` catalog rows alongside env fallback.
 * - Exposes a Tier 1 Workspace Server URL switcher calling `refreshRuntimeBrandAndPolicy`
 *   (strictly hidden when `allowServerSwitching === false`).
 * - Gates `'Developer options'` (`DevTokenSheet`) strictly behind `__DEV__`.
 * - Renders clickable `https://`-validated Terms & Privacy Policy links from `extra.mjBrand.links`.
 * - Supports configurable brand/remote tagline and optional Sign in with Apple capability hook.
 */
export default function LoginScreen() {
    const { Colors, BrandDisplayName, ActiveLogoUrl } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const {
        status,
        error,
        activeServerUrl,
        allowServerSwitching,
        stampedBrand,
        discoveredProviders,
        loginScreen,
        refreshRuntimeBrandAndPolicy,
        bootWithAuth0Tokens,
        bootWithMsalTokens,
        bootWithExternalToken,
    } = useMJ();
    const { signIn: signInAuth0, ready: auth0Ready, configured: auth0Configured } = useAuth0Auth();
    const { signIn: signInMsal, ready: msalReady, configured: msalConfigured } = useMsalAuth();

    const [signingInKey, setSigningInKey] = useState<string | null>(null);
    const [localError, setLocalError] = useState<string | null>(null);
    const [devSheet, setDevSheet] = useState(false);
    const [logoFailed, setLogoFailed] = useState(false);
    const [serverSwitcherOpen, setServerSwitcherOpen] = useState(false);
    const [serverUrlDraft, setServerUrlDraft] = useState(activeServerUrl);
    const [switchingServer, setSwitchingServer] = useState(false);
    const [serverSwitchError, setServerSwitchError] = useState<string | null>(null);

    const showDeveloperOptions = ShouldShowDeveloperOptions();
    const noProviderNotice = ResolveNoProviderNoticeCopy(showDeveloperOptions);
    const [retryingProviders, setRetryingProviders] = useState(false);
    const tagline = ResolveLoginTagline({
        BrandLoginTagline: stampedBrand.LoginTagline,
        RemoteLoginScreen: loginScreen,
    });
    const termsUrl = ResolveLegalLinkUrl(stampedBrand.Links.TermsOfServiceUrl);
    const privacyUrl = ResolveLegalLinkUrl(stampedBrand.Links.PrivacyPolicyUrl);

    const authOptions = useMemo(
        () =>
            ResolveLoginAuthOptions({
                DiscoveredProviders: discoveredProviders,
                Auth0Configured: auth0Configured,
                Auth0Ready: auth0Ready,
                MsalConfigured: msalConfigured,
                MsalReady: msalReady,
                AppleSignInEnabled: stampedBrand.Capabilities.AppleSignInEnabled,
            }),
        [
            discoveredProviders,
            auth0Configured,
            auth0Ready,
            msalConfigured,
            msalReady,
            stampedBrand.Capabilities.AppleSignInEnabled,
        ],
    );

    useEffect(() => {
        setLogoFailed(false);
    }, [ActiveLogoUrl]);

    useEffect(() => {
        setServerUrlDraft(activeServerUrl);
    }, [activeServerUrl]);

    const postLoginRoute = useMemo(() => {
        const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
        const tabPlan = ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: enabledModules,
            ContributedTabs: contributedTabs,
        });
        return ResolveInitialTabRoute(tabPlan);
    }, [stampedBrand.Capabilities.Tabs, stampedBrand.Capabilities.EnabledModules]);

    const navRef = UseOptionalNavigationContainerRef();

    useEffect(() => {
        if (status !== 'ready') return undefined;
        return RunWhenRootStackReady(navRef, () => {
            const coordinator = PluginDeepLinkCoordinator.Instance;
            coordinator.SetSessionStatus('ready');
            const pendingDeepLink = coordinator.ConsumePendingAuthReplay();
            if (pendingDeepLink) {
                router.replace(BuildExpoRouterHrefForPluginMatch(pendingDeepLink) as Href);
                return;
            }
            if (coordinator.WasReplayConsumedInCurrentSession()) {
                return;
            }
            router.replace(postLoginRoute as Href);
        });
    }, [status, postLoginRoute, navRef]);

    const handleProviderSignIn = async (option: LoginAuthButtonOption) => {
        setLocalError(null);
        setSigningInKey(option.Key);
        try {
            if (option.Kind === 'auth0') {
                const configOverride = option.FromCatalog
                    ? {
                          Domain: option.Domain,
                          ClientId: option.ClientId,
                          Scopes: option.Scopes,
                      }
                    : undefined;
                const tokens = await signInAuth0(configOverride, activeServerUrl);
                await bootWithAuth0Tokens(tokens);
            } else if (option.Kind === 'msal') {
                const configOverride = option.FromCatalog
                    ? {
                          Authority: option.Issuer,
                          ClientId: option.ClientId,
                          Scopes: option.Scopes,
                      }
                    : undefined;
                const tokens = await signInMsal(configOverride, activeServerUrl);
                await bootWithMsalTokens(tokens);
            } else if (option.Kind === 'apple') {
                const handler = GetAppleSignInHandler();
                if (!handler) {
                    throw new Error('Sign in with Apple is not available on this build.');
                }
                const token = await handler({ Option: option, ActiveServerUrl: activeServerUrl });
                await bootWithExternalToken(token);
            } else {
                const handler = GetOidcSignInHandler();
                if (!handler) {
                    throw new Error(`Provider "${option.DisplayName}" is not supported on this build.`);
                }
                const token = await handler({ Option: option, ActiveServerUrl: activeServerUrl });
                await bootWithExternalToken(token);
            }
        } catch (e) {
            setLocalError(e instanceof Error ? e.message : String(e));
        } finally {
            setSigningInKey(null);
        }
    };

    const handleSwitchServer = async () => {
        setServerSwitchError(null);
        const validation = ValidateServerSwitchUrl(serverUrlDraft);
        if (!validation.Valid) {
            setServerSwitchError(validation.Error ?? 'Invalid server URL.');
            return;
        }
        setSwitchingServer(true);
        try {
            await refreshRuntimeBrandAndPolicy(validation.NormalizedUrl);
            setServerSwitcherOpen(false);
        } catch (e) {
            setServerSwitchError(e instanceof Error ? e.message : String(e));
        } finally {
            setSwitchingServer(false);
        }
    };

    const handleRetryProviders = async () => {
        setLocalError(null);
        setRetryingProviders(true);
        try {
            await refreshRuntimeBrandAndPolicy();
        } catch (e) {
            setLocalError(e instanceof Error ? e.message : String(e));
        } finally {
            setRetryingProviders(false);
        }
    };

    const busy = signingInKey !== null || status === 'loading' || switchingServer || retryingProviders;
    const anyProviderConfigured = authOptions.some((o) => o.Ready);

    return (
        <SafeAreaView style={styles.safe}>
            <ScrollView
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
            >
                <View style={styles.hero}>
                    <View style={styles.logoMark}>
                        {ActiveLogoUrl && !logoFailed ? (
                            <Image
                                source={{ uri: ActiveLogoUrl }}
                                style={styles.logoImage}
                                resizeMode="contain"
                                onError={() => setLogoFailed(true)}
                            />
                        ) : (
                            <Text style={styles.logoLetter}>
                                {BrandDisplayName.trim().charAt(0).toUpperCase() || 'M'}
                            </Text>
                        )}
                    </View>
                    <Text style={styles.wordmark}>{BrandDisplayName}</Text>
                    <Text style={styles.tagline} testID="login-tagline">
                        {tagline}
                    </Text>
                </View>

                {/* Tier 1 Container workspace server switcher (hidden in Tier 3 locked builds). */}
                {allowServerSwitching ? (
                    <View style={styles.serverCard} testID="login-server-switcher">
                        <Pressable
                            testID="login-server-switcher-toggle"
                            accessibilityRole="button"
                            onPress={() => setServerSwitcherOpen((prev) => !prev)}
                            style={styles.serverHeader}
                        >
                            <Icons.Server size={15} color={Colors.brand} />
                            <View style={styles.serverMeta}>
                                <Text style={styles.serverLabel}>Workspace server</Text>
                                <Text style={styles.serverUrlText} numberOfLines={1}>
                                    {activeServerUrl}
                                </Text>
                            </View>
                            <Text style={styles.serverAction}>
                                {serverSwitcherOpen ? 'Close' : 'Switch'}
                            </Text>
                        </Pressable>

                        {serverSwitcherOpen ? (
                            <View style={styles.serverEditor}>
                                <TextInput
                                    testID="login-server-url-input"
                                    value={serverUrlDraft}
                                    onChangeText={setServerUrlDraft}
                                    placeholder="https://api.your-workspace.org"
                                    placeholderTextColor={Colors.ink3}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    keyboardType="url"
                                    style={styles.serverInput}
                                />
                                <Pressable
                                    testID="login-server-apply-button"
                                    accessibilityRole="button"
                                    disabled={switchingServer}
                                    onPress={() => void handleSwitchServer()}
                                    style={[styles.serverApplyBtn, switchingServer && styles.disabled]}
                                >
                                    {switchingServer ? (
                                        <ActivityIndicator color={Colors.inverse} size="small" />
                                    ) : (
                                        <Text style={styles.serverApplyText}>Connect & Discover Providers</Text>
                                    )}
                                </Pressable>
                                {serverSwitchError ? (
                                    <Text style={styles.serverError}>{serverSwitchError}</Text>
                                ) : null}
                            </View>
                        ) : null}
                    </View>
                ) : null}

                <View style={styles.form}>
                    {authOptions.map((option, idx) => {
                        const isPrimary = idx === 0;
                        const isApple = option.Kind === 'apple';
                        const isBusyThis = signingInKey === option.Key;
                        return (
                            <View key={option.Key}>
                                {idx === 1 ? (
                                    <View style={styles.divider}>
                                        <View style={styles.dividerLine} />
                                        <Text style={styles.dividerText}>or</Text>
                                        <View style={styles.dividerLine} />
                                    </View>
                                ) : null}
                                <Pressable
                                    testID={`login-provider-${option.Kind}`}
                                    style={[
                                        isPrimary ? styles.primary : isApple ? styles.appleBtn : styles.secondary,
                                        idx > 1 && styles.extraProviderBtn,
                                        (!option.Ready || busy) && styles.disabled,
                                    ]}
                                    onPress={() => void handleProviderSignIn(option)}
                                    disabled={!option.Ready || busy}
                                >
                                    {isBusyThis ? (
                                        <ActivityIndicator
                                            color={isPrimary || isApple ? Colors.inverse : Colors.ink}
                                        />
                                    ) : (
                                        <>
                                            {isPrimary ? (
                                                <View style={styles.primaryIcon}>
                                                    <Text style={styles.primaryIconText}>
                                                        {option.DisplayName.charAt(0).toUpperCase()}
                                                    </Text>
                                                </View>
                                            ) : null}
                                            <Text
                                                style={
                                                    isPrimary || isApple ? styles.primaryText : styles.secondaryText
                                                }
                                            >
                                                Continue with {option.DisplayName}
                                            </Text>
                                            {isPrimary ? (
                                                <Icons.ChevronRight
                                                    size={16}
                                                    color={Colors.inverse}
                                                    strokeWidth={2.5}
                                                />
                                            ) : null}
                                        </>
                                    )}
                                </Pressable>
                            </View>
                        );
                    })}

                    {!anyProviderConfigured ? (
                        <View style={styles.configNotice} testID="login-no-provider-notice">
                            <Text style={styles.configNoticeTitle}>{noProviderNotice.Title}</Text>
                            <Text style={styles.configNoticeText}>{noProviderNotice.Message}</Text>
                            <Pressable
                                testID="login-retry-providers-button"
                                accessibilityRole="button"
                                disabled={busy}
                                onPress={() => void handleRetryProviders()}
                                style={[styles.retryNoticeBtn, busy && styles.disabled]}
                            >
                                {retryingProviders ? (
                                    <ActivityIndicator color={Colors.brand} size="small" />
                                ) : (
                                    <Text style={styles.retryNoticeBtnText}>{noProviderNotice.RetryLabel}</Text>
                                )}
                            </Pressable>
                        </View>
                    ) : null}

                    {localError || error ? (
                        <View style={styles.errorBox}>
                            <Text style={styles.errorTitle}>Sign-in failed</Text>
                            <Text style={styles.errorText} numberOfLines={6}>
                                {localError ?? error?.message}
                            </Text>
                        </View>
                    ) : null}

                    {/* Strictly gated behind __DEV__ so Release builds never ship DevTokenSheet. */}
                    {showDeveloperOptions ? (
                        <Pressable
                            testID="login-dev-options-button"
                            onPress={() => setDevSheet(true)}
                            hitSlop={6}
                        >
                            <Text style={styles.devLink}>Developer options</Text>
                        </Pressable>
                    ) : null}
                </View>

                <View style={styles.footerRow} testID="login-legal-footer">
                    <Text style={styles.footer}>By signing in you agree to {BrandDisplayName}'s </Text>
                    {termsUrl ? (
                        <Pressable
                            testID="login-terms-link"
                            accessibilityRole="link"
                            onPress={() => void Linking.openURL(termsUrl)}
                        >
                            <Text style={styles.footerLink}>Terms</Text>
                        </Pressable>
                    ) : (
                        <Text style={styles.footer}>Terms</Text>
                    )}
                    <Text style={styles.footer}> and </Text>
                    {privacyUrl ? (
                        <Pressable
                            testID="login-privacy-link"
                            accessibilityRole="link"
                            onPress={() => void Linking.openURL(privacyUrl)}
                        >
                            <Text style={styles.footerLink}>Privacy Policy</Text>
                        </Pressable>
                    ) : (
                        <Text style={styles.footer}>Privacy Policy</Text>
                    )}
                    <Text style={styles.footer}>.</Text>
                </View>
            </ScrollView>

            {showDeveloperOptions ? (
                <DevTokenSheet open={devSheet} onClose={() => setDevSheet(false)} />
            ) : null}
        </SafeAreaView>
    );
}

/**
 * Developer-only modal sheet (`__DEV__` only) for pasting a raw JWT during local API testing.
 */
function DevTokenSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { setDevToken, status } = useMJ();
    const [token, setToken] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);

    const handleSubmit = async () => {
        const t = token.trim();
        if (!t) return;
        setSubmitError(null);
        setSubmitting(true);
        try {
            await setDevToken(t);
            setToken('');
            onClose();
        } catch (e) {
            setSubmitError(e instanceof Error ? e.message : String(e));
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <LockAwareModal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
            <SafeAreaView style={styles.sheet} edges={['top', 'bottom']}>
                <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
                    <View style={styles.sheetHeader}>
                        <Text style={styles.sheetTitle}>Developer · Paste JWT</Text>
                        <Pressable hitSlop={8} onPress={onClose}>
                            <Icons.ChevronLeft size={22} color={Colors.ink} strokeWidth={2.2} />
                        </Pressable>
                    </View>
                    <ScrollView contentContainerStyle={styles.sheetBody}>
                        <Text style={styles.copy}>
                            Paste a JWT to bypass the OAuth flow for local API testing. Token is stored in
                            expo-secure-store.
                        </Text>
                        <TextInput
                            value={token}
                            onChangeText={setToken}
                            placeholder="eyJhbGciOiJSUzI1NiIs…"
                            placeholderTextColor={Colors.ink3}
                            style={styles.input}
                            autoCapitalize="none"
                            autoCorrect={false}
                            multiline
                            numberOfLines={6}
                        />
                        <Pressable
                            style={[styles.primary, !token.trim() && styles.disabled]}
                            onPress={handleSubmit}
                            disabled={!token.trim() || submitting}
                        >
                            {submitting || status === 'loading' ? (
                                <ActivityIndicator color={Colors.inverse} />
                            ) : (
                                <Text style={styles.primaryText}>Connect</Text>
                            )}
                        </Pressable>
                        {submitError ? (
                            <View style={styles.errorBox}>
                                <Text style={styles.errorTitle}>Connection failed</Text>
                                <Text style={styles.errorText} numberOfLines={6}>
                                    {submitError}
                                </Text>
                            </View>
                        ) : null}
                    </ScrollView>
                </KeyboardAvoidingView>
            </SafeAreaView>
        </LockAwareModal>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        safe: { flex: 1, backgroundColor: Colors.bg },
        scrollContent: { flexGrow: 1, justifyContent: 'space-between', paddingBottom: 32 },

        hero: { paddingHorizontal: 36, paddingTop: 48, alignItems: 'center' },
        logoMark: {
            width: 80,
            height: 80,
            borderRadius: 22,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 20,
            ...Shadow.cardLarge,
        },
        logoImage: { width: 52, height: 52 },
        logoLetter: { color: Colors.inverse, fontSize: 38, fontWeight: '800', letterSpacing: -1.5 },
        wordmark: { fontSize: 32, fontWeight: '700', letterSpacing: -0.6, color: Colors.ink, textAlign: 'center' },
        tagline: { fontSize: 16, color: Colors.ink2, marginTop: 6, textAlign: 'center' },

        serverCard: {
            marginHorizontal: 28,
            marginTop: 24,
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            paddingHorizontal: 13,
            paddingVertical: 11,
            gap: 10,
        },
        serverHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
        serverMeta: { flex: 1, gap: 1 },
        serverLabel: { fontSize: 11, fontWeight: Type.bold, color: Colors.ink3, letterSpacing: 0.6 },
        serverUrlText: { fontSize: 12.5, fontWeight: Type.medium, color: Colors.ink },
        serverAction: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },
        serverEditor: { gap: 8, paddingTop: 4 },
        serverInput: {
            backgroundColor: Colors.bg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.md,
            paddingHorizontal: 12,
            paddingVertical: 9,
            fontSize: 13,
            color: Colors.ink,
        },
        serverApplyBtn: {
            height: 40,
            borderRadius: Radius.md,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
        },
        serverApplyText: { color: Colors.inverse, fontSize: 13, fontWeight: Type.semibold },
        serverError: { fontSize: 12, color: Colors.danger },

        form: { paddingHorizontal: 28, marginTop: 28 },

        primary: {
            height: 52,
            backgroundColor: Colors.ink,
            borderRadius: Radius.lg,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            paddingHorizontal: 14,
            ...Shadow.cardLarge,
        },
        primaryIcon: {
            width: 22,
            height: 22,
            borderRadius: 11,
            backgroundColor: Colors.brand,
            alignItems: 'center',
            justifyContent: 'center',
        },
        primaryIconText: { color: Colors.inverse, fontSize: 11, fontWeight: '700' },
        primaryText: { color: Colors.inverse, fontSize: 15.5, fontWeight: Type.semibold },

        appleBtn: {
            height: 48,
            borderRadius: Radius.lg,
            backgroundColor: Colors.ink,
            alignItems: 'center',
            justifyContent: 'center',
        },
        extraProviderBtn: { marginTop: 10 },

        divider: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 16 },
        dividerLine: { flex: 1, height: 1, backgroundColor: Colors.line2 },
        dividerText: { color: Colors.ink3, fontSize: 12, fontWeight: Type.medium, letterSpacing: 0.4 },

        secondary: {
            height: 48,
            borderRadius: Radius.lg,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            alignItems: 'center',
            justifyContent: 'center',
        },
        secondaryText: { color: Colors.ink, fontSize: 14.5, fontWeight: Type.semibold },

        disabled: { opacity: 0.4 },

        errorBox: {
            marginTop: 18,
            padding: 14,
            backgroundColor: Colors.dangerSoft,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        errorTitle: { fontSize: 12, fontWeight: Type.bold, color: Colors.danger, letterSpacing: 0.8 },
        errorText: { fontSize: 12.5, color: Colors.danger, marginTop: 4, lineHeight: 17 },

        configNotice: {
            marginTop: 18,
            padding: 14,
            backgroundColor: Colors.warnSoft,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        configNoticeTitle: { fontSize: 12, fontWeight: Type.bold, color: Colors.warn, letterSpacing: 0.6 },
        configNoticeText: { fontSize: 12.5, color: Colors.ink2, marginTop: 4, lineHeight: 17 },
        retryNoticeBtn: {
            alignSelf: 'flex-start',
            marginTop: 10,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        retryNoticeBtnText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },

        devLink: {
            textAlign: 'center',
            marginTop: 22,
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink3,
            letterSpacing: 0.2,
        },

        footerRow: {
            marginTop: 32,
            paddingHorizontal: 32,
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'center',
            alignItems: 'center',
        },
        footer: { fontSize: 12, color: Colors.ink3, lineHeight: 18 },
        footerLink: { fontSize: 12, color: Colors.brand, fontWeight: Type.semibold, lineHeight: 18 },

        sheet: { flex: 1, backgroundColor: Colors.bg },
        sheetHeader: {
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingHorizontal: 18,
            paddingVertical: 14,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: Colors.line2,
        },
        sheetTitle: { fontSize: 18, fontWeight: Type.semibold, color: Colors.ink, letterSpacing: -0.2 },
        sheetBody: { padding: 18, gap: 14 },
        copy: { fontSize: 14, color: Colors.ink2, lineHeight: 21 },
        input: {
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            borderRadius: Radius.lg,
            padding: 14,
            fontSize: 13,
            color: Colors.ink,
            fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
            minHeight: 120,
            textAlignVertical: 'top',
            ...Shadow.card,
        },
    });
