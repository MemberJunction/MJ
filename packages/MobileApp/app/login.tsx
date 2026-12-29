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
import * as Clipboard from 'expo-clipboard';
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
import { Env } from '@/config/env';
import { BuildMobileApiBaseUrl } from '@/brand/runtime-brand-hydration';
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
        hasSwitchedServer,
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
                EnvAuth0Domain: Env.auth0Domain,
                EnvAuth0ClientId: Env.auth0ClientId,
                EnvMsalAuthority: Env.msalAuthority,
                EnvMsalClientId: Env.msalClientId,
                IsDefaultWorkspace: !hasSwitchedServer,
            }),
        [
            discoveredProviders,
            auth0Configured,
            auth0Ready,
            msalConfigured,
            msalReady,
            stampedBrand.Capabilities.AppleSignInEnabled,
            hasSwitchedServer,
        ],
    );

    useEffect(() => {
        setLogoFailed(false);
    }, [ActiveLogoUrl]);

    useEffect(() => {
        setServerUrlDraft(activeServerUrl);
    }, [activeServerUrl]);

    // Post-login landing (pending deep-link replay or OrderedTabs[0] route) is owned by
    // `<PluginDeepLinkReplayBoot />` mounted inside `<BootGate>` after `status === 'ready'`,
    // because `BootGate` unmounts this screen during `no-token -> loading -> ready`.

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

    const busy = signingInKey !== null || status === 'loading' || switchingServer || retryingProviders;

    const handleSwitchServer = async () => {
        if (busy) return;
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
        if (busy) return;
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
                            disabled={busy}
                            onPress={() => setServerSwitcherOpen((prev) => !prev)}
                            style={[styles.serverHeader, busy && styles.disabled]}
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
                                    editable={!busy}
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
                                    disabled={busy}
                                    onPress={() => void handleSwitchServer()}
                                    style={[styles.serverApplyBtn, busy && styles.disabled]}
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
                            style={styles.devBtn}
                            onPress={() => setDevSheet(true)}
                            hitSlop={6}
                        >
                            <Icons.Settings size={14} color={Colors.ink2} strokeWidth={2} />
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

/** A local-dev user returned by `GET /auth/dev-users` when `MJ_DEV_AUTH_ENABLED=true`. */
interface LocalDevUserOption {
    // case-violation-ok-legacy-back-compat: server /auth/dev-users JSON wire contract
    readonly id: string;
    // case-violation-ok-legacy-back-compat: server /auth/dev-users JSON wire contract
    readonly email: string;
    // case-violation-ok-legacy-back-compat: server /auth/dev-users JSON wire contract
    readonly name?: string;
    // case-violation-ok-legacy-back-compat: server /auth/dev-users JSON wire contract
    readonly type?: string;
    // case-violation-ok-legacy-back-compat: server /auth/dev-users JSON wire contract
    readonly roles?: readonly string[];
}

/**
 * Developer-only modal sheet (`__DEV__` only) supporting 1-tap local-dev login
 * (`GET /auth/dev-users` + `POST /auth/dev-login` when enabled on a local MJAPI)
 * as well as pasting a raw JWT manually.
 */
function DevTokenSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const { setDevToken, status, activeServerUrl } = useMJ();
    const [token, setToken] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [devUsers, setDevUsers] = useState<LocalDevUserOption[]>([]);
    const [loadingUsers, setLoadingUsers] = useState(false);
    const [userQuery, setUserQuery] = useState('');
    const [signingInEmail, setSigningInEmail] = useState<string | null>(null);

    const apiBase = useMemo(() => BuildMobileApiBaseUrl(activeServerUrl), [activeServerUrl]);

    useEffect(() => {
        if (!open || !apiBase) return;
        let cancelled = false;
        setLoadingUsers(true);
        void fetch(`${apiBase}/auth/dev-users`)
            .then(async (res) => {
                if (!res.ok) return null;
                return (await res.json()) as { success?: boolean; users?: LocalDevUserOption[] };
            })
            .then((payload) => {
                if (cancelled || !payload?.success || !Array.isArray(payload.users)) return;
                // Surface Owner/Administrator accounts first for quick local testing.
                const sorted = [...payload.users].sort((a, b) => {
                    const rank = (u: LocalDevUserOption) => {
                        const t = (u.type ?? '').trim().toLowerCase();
                        if (t === 'owner') return 0;
                        if ((u.roles ?? []).some((r) => /admin|developer/i.test(r))) return 1;
                        return 2;
                    };
                    const diff = rank(a) - rank(b);
                    return diff !== 0 ? diff : (a.name ?? a.email).localeCompare(b.name ?? b.email);
                });
                setDevUsers(sorted);
            })
            .catch(() => {
                // Local dev auth endpoint unavailable — fall back gracefully to manual JWT paste.
            })
            .finally(() => {
                if (!cancelled) setLoadingUsers(false);
            });
        return () => {
            cancelled = true;
        };
    }, [open, apiBase]);

    const filteredUsers = useMemo(() => {
        const q = userQuery.trim().toLowerCase();
        const list = q
            ? devUsers.filter(
                  (u) =>
                      u.email.toLowerCase().includes(q) ||
                      (u.name ?? '').toLowerCase().includes(q),
              )
            : devUsers;
        return list.slice(0, 8);
    }, [devUsers, userQuery]);

    const handleDevUserLogin = async (email: string) => {
        if (!apiBase || submitting || signingInEmail) return;
        setSubmitError(null);
        setSigningInEmail(email);
        try {
            const res = await fetch(`${apiBase}/auth/dev-login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email }),
            });
            const data = (await res.json()) as { success?: boolean; token?: string; error?: string };
            if (!res.ok || !data.success || !data.token) {
                throw new Error(data.error ?? `Local dev login failed (${res.status})`);
            }
            await setDevToken(data.token);
            onClose();
        } catch (e) {
            setSubmitError(e instanceof Error ? e.message : String(e));
        } finally {
            setSigningInEmail(null);
        }
    };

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

    const handlePasteClipboard = async () => {
        try {
            const clip = await Clipboard.getStringAsync();
            if (clip && clip.trim()) {
                setToken(clip.trim());
                setSubmitError(null);
            }
        } catch {
            // Clipboard read is best-effort
        }
    };

    return (
        <LockAwareModal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
            <SafeAreaView style={styles.sheet} edges={['top', 'bottom']}>
                <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
                    <View style={styles.sheetHeader}>
                        <Text style={styles.sheetTitle}>Developer · Local Sign-In</Text>
                        <Pressable hitSlop={8} onPress={onClose}>
                            <Icons.X size={20} color={Colors.ink} strokeWidth={2.2} />
                        </Pressable>
                    </View>
                    <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
                        {loadingUsers ? (
                            <View style={styles.devUsersLoading}>
                                <ActivityIndicator size="small" color={Colors.brand} />
                                <Text style={styles.copy}>Checking local dev auth on {apiBase}…</Text>
                            </View>
                        ) : devUsers.length > 0 ? (
                            <View style={styles.devUsersSection}>
                                <Text style={styles.sheetSectionLabel}>1-TAP LOCAL DEV LOGIN</Text>
                                <TextInput
                                    value={userQuery}
                                    onChangeText={setUserQuery}
                                    placeholder="Filter users by name or email…"
                                    placeholderTextColor={Colors.ink3}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    style={styles.serverInput}
                                />
                                <View style={styles.devUsersCard}>
                                    {filteredUsers.map((u, idx) => {
                                        const isSigningThis = signingInEmail === u.email;
                                        return (
                                            <Pressable
                                                key={u.id}
                                                disabled={signingInEmail !== null || submitting}
                                                onPress={() => void handleDevUserLogin(u.email)}
                                                style={[
                                                    styles.devUserRow,
                                                    idx > 0 && styles.devUserRowDivider,
                                                ]}
                                            >
                                                <View style={styles.devUserAvatar}>
                                                    <Text style={styles.devUserAvatarText}>
                                                        {(u.name || u.email).trim().charAt(0).toUpperCase()}
                                                    </Text>
                                                </View>
                                                <View style={{ flex: 1 }}>
                                                    <Text style={styles.devUserName} numberOfLines={1}>
                                                        {u.name || u.email}
                                                    </Text>
                                                    <Text style={styles.devUserEmail} numberOfLines={1}>
                                                        {u.email}
                                                    </Text>
                                                </View>
                                                {isSigningThis ? (
                                                    <ActivityIndicator size="small" color={Colors.brand} />
                                                ) : (
                                                    <Icons.ChevronRight size={15} color={Colors.ink3} />
                                                )}
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>
                        ) : null}

                        <Text style={styles.sheetSectionLabel}>OR PASTE A JWT MANUALLY</Text>
                        <Text style={styles.copy}>
                            Paste a local dev JWT to bypass OAuth during local API testing. The token is stored in
                            expo-secure-store.
                        </Text>
                        <View style={styles.sheetQuickRow}>
                            <Pressable style={styles.sheetQuickBtn} onPress={() => void handlePasteClipboard()}>
                                <Icons.Copy size={14} color={Colors.brand} strokeWidth={2.1} />
                                <Text style={styles.sheetQuickBtnText}>Paste from clipboard</Text>
                            </Pressable>
                            {token.trim().length > 0 ? (
                                <Pressable style={styles.sheetQuickBtn} onPress={() => setToken('')}>
                                    <Icons.X size={14} color={Colors.ink3} strokeWidth={2.1} />
                                    <Text style={[styles.sheetQuickBtnText, { color: Colors.ink3 }]}>Clear</Text>
                                </Pressable>
                            ) : null}
                        </View>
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
            backgroundColor: Colors.brand,
            borderRadius: Radius.lg,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            paddingHorizontal: 14,
            ...Shadow.cardLarge,
        },
        primaryIcon: {
            width: 24,
            height: 24,
            borderRadius: 12,
            backgroundColor: 'rgba(255,255,255,0.2)',
            alignItems: 'center',
            justifyContent: 'center',
        },
        primaryIconText: { color: Colors.inverse, fontSize: 11.5, fontWeight: '700' },
        primaryText: { color: Colors.inverse, fontSize: 15.5, fontWeight: Type.semibold },

        appleBtn: {
            height: 48,
            borderRadius: Radius.lg,
            backgroundColor: Colors.brand,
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

        devBtn: {
            alignSelf: 'center',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            marginTop: 22,
            paddingHorizontal: 14,
            paddingVertical: 8,
            borderRadius: Radius.pill,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        devLink: {
            fontSize: 12.5,
            fontWeight: Type.semibold,
            color: Colors.ink2,
            letterSpacing: 0.2,
        },
        sheetQuickRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
        sheetQuickBtn: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: Radius.md,
            backgroundColor: Colors.surface,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
        },
        sheetQuickBtnText: { fontSize: 12.5, fontWeight: Type.semibold, color: Colors.brand },
        sheetSectionLabel: {
            fontSize: 11,
            fontWeight: Type.bold,
            color: Colors.ink3,
            letterSpacing: 1.2,
            marginTop: 4,
        },
        devUsersLoading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
        devUsersSection: { gap: 10, marginBottom: 8 },
        devUsersCard: {
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
            ...Shadow.card,
        },
        devUserRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 11,
            paddingHorizontal: 13,
            paddingVertical: 11,
        },
        devUserRowDivider: {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: Colors.line2,
        },
        devUserAvatar: {
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: Colors.brandSoft,
            alignItems: 'center',
            justifyContent: 'center',
        },
        devUserAvatarText: { fontSize: 13, fontWeight: Type.bold, color: Colors.brand },
        devUserName: { fontSize: 14, fontWeight: Type.semibold, color: Colors.ink },
        devUserEmail: { fontSize: 12, color: Colors.ink3, marginTop: 1 },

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
