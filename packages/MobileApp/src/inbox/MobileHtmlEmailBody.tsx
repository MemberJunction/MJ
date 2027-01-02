/**
 * @fileoverview Safe, sandboxed, auto-resizing HTML email body renderer for Mobile Unified Inbox.
 *
 * Renders rich HTML emails and newsletters (e.g. *The Information*, Substack, Outlook HTML)
 * inside a hardened `react-native-webview` with:
 * - Strict allowlist sanitization via {@link SanitizeEmailHtml} (or pre-sanitized HTML from parent)
 * - Strict CSP (`default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';`)
 * - `originWhitelist={['*']}` paired with strict `onShouldStartLoadWithRequest` so EVERY
 *   navigation passes through {@link EvaluateEmailWebViewNavigation} (internal load allowed
 *   ONLY for `about:blank`; external `Linking.openURL` ONLY for verified top-frame `https:`/`mailto:`)
 * - Smooth dynamic height reporting via `injectedJavaScript` (no nested double-scrollbars)
 * - Light/Dark theme token alignment (zero hardcoded hex colors)
 * - Automatic fallback to clean plain-text `<Text>` on empty content, WebView error, or process termination
 */

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import {
    BuildEmailHeightReporterScript,
    BuildSandboxedEmailHtmlDocument,
    EvaluateEmailWebViewNavigation,
    HasRenderableEmailHtmlContent,
    INITIAL_EMAIL_WEBVIEW_HEIGHT,
    ParseEmailHeightMessage,
    SanitizeEmailHtml,
    type EmailHtmlPalette,
} from '@/inbox/email-html-sanitizer';
import { DeriveMobileTheme, UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import type { MobileColorPalette } from '@/theme/tokens';

/** Props for {@link MobileHtmlEmailBody}. */
export interface MobileHtmlEmailBodyProps {
    /** Raw HTML email body (`MJ: Inbox Messages.BodyHTML`). */
    readonly Html: string;
    /** Optional pre-sanitized HTML body (avoids duplicate sanitization when parent already ran {@link PrepareRenderableEmailHtml}). */
    readonly PreSanitizedHtml?: string;
    /** Clean plain-text fallback (`SanitizeInboxMessageBody`) used if sanitized HTML is empty or WebView fails. */
    readonly FallbackPlainText: string;
    /** Optional override for the background surface token (e.g. outbound tinted card). */
    readonly SurfaceBackground?: string;
    /** Optional test identifier for deterministic component testing. */
    readonly TestID?: string;
    /** Optional external link opener override (defaults to `Linking.openURL`). */
    readonly OnOpenExternalUrl?: (url: string) => void | Promise<unknown>;
}

function toEmailPalette(colors: MobileColorPalette, surfaceOverride?: string): EmailHtmlPalette {
    return {
        Bg: colors.bg,
        Surface: surfaceOverride ?? colors.surface,
        Surface2: colors.surface2,
        Ink: colors.ink,
        Ink2: colors.ink2,
        Ink3: colors.ink3,
        Line2: colors.line2,
        Line3: colors.line3,
        Brand: colors.brand,
    };
}

/**
 * Sandboxed, auto-resizing HTML email body viewer for `MobileInboxThreadDetail`.
 * Falls back cleanly to {@link MobileHtmlEmailBodyProps.FallbackPlainText} when sanitized
 * HTML has no renderable content or the WebView encounters an error or process termination.
 */
export function MobileHtmlEmailBody({
    Html,
    PreSanitizedHtml,
    FallbackPlainText,
    SurfaceBackground,
    TestID = 'mobile-html-email-body',
    OnOpenExternalUrl,
}: MobileHtmlEmailBodyProps) {
    const { Colors, IsDark } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const instanceId = useId();
    const messageToken = useMemo(() => `mj-email-${instanceId}`, [instanceId]);

    const [height, setHeight] = useState<number>(INITIAL_EMAIL_WEBVIEW_HEIGHT);
    const [isHeightCapped, setIsHeightCapped] = useState<boolean>(false);
    const [webViewFailed, setWebViewFailed] = useState<boolean>(false);

    useEffect(() => {
        setHeight(INITIAL_EMAIL_WEBVIEW_HEIGHT);
        setIsHeightCapped(false);
        setWebViewFailed(false);
    }, [Html, PreSanitizedHtml, IsDark]);

    const effectiveSurface = SurfaceBackground ?? Colors.surface;
    const sanitizedHtml = useMemo(() => {
        if (PreSanitizedHtml !== undefined) {
            return PreSanitizedHtml;
        }
        const lightInk = DeriveMobileTheme('light').Colors.ink;
        const darkInk = DeriveMobileTheme('dark').Colors.ink;
        return SanitizeEmailHtml(Html, {
            IsDark,
            BaseSurfaceColor: effectiveSurface,
            OnLightInk: lightInk,
            OnDarkInk: darkInk,
            BrandColor: Colors.brand,
        });
    }, [Html, PreSanitizedHtml, IsDark, effectiveSurface, Colors.brand]);

    const hasRenderableContent = useMemo(
        () => HasRenderableEmailHtmlContent(sanitizedHtml),
        [sanitizedHtml],
    );

    const documentHtml = useMemo(
        () =>
            hasRenderableContent
                ? BuildSandboxedEmailHtmlDocument(
                      sanitizedHtml,
                      toEmailPalette(Colors, SurfaceBackground),
                      IsDark,
                  )
                : '',
        [hasRenderableContent, sanitizedHtml, Colors, SurfaceBackground, IsDark],
    );

    const heightReporterScript = useMemo(
        () => BuildEmailHeightReporterScript(messageToken),
        [messageToken],
    );

    const handleMessage = useCallback(
        (event: WebViewMessageEvent) => {
            const parsed = ParseEmailHeightMessage(event.nativeEvent.data, messageToken);
            if (!parsed) return;
            setHeight(parsed.Height);
            setIsHeightCapped(parsed.IsCapped);
        },
        [messageToken],
    );

    const handleShouldStartLoad = useCallback(
        (request: ShouldStartLoadRequest) => {
            const decision = EvaluateEmailWebViewNavigation(
                {
                    Url: request.url,
                    IsTopFrame: request.isTopFrame,
                    NavigationType: request.navigationType,
                },
                Platform.OS,
            );
            if (decision === 'allow') {
                return true;
            }
            if (decision === 'open-external') {
                const targetUrl = (request.url ?? '').trim();
                const opener = OnOpenExternalUrl ?? ((u: string) => Linking.openURL(u));
                Promise.resolve(opener(targetUrl)).catch(() => {
                    // Non-fatal external link open failure.
                });
            }
            return false;
        },
        [OnOpenExternalUrl],
    );

    const handleWebViewError = useCallback(() => {
        setWebViewFailed(true);
    }, []);

    if (!hasRenderableContent || webViewFailed) {
        return (
            <Text style={styles.fallbackText} selectable testID={`${TestID}-fallback`}>
                {FallbackPlainText.trim() || '(Empty message)'}
            </Text>
        );
    }

    return (
        <View style={[styles.container, { height }]} testID={TestID}>
            <WebView
                testID={`${TestID}-webview`}
                originWhitelist={['*']}
                source={{ html: documentHtml, baseUrl: 'about:blank' }}
                javaScriptEnabled
                injectedJavaScript={heightReporterScript}
                injectedJavaScriptForMainFrameOnly
                domStorageEnabled={false}
                thirdPartyCookiesEnabled={false}
                sharedCookiesEnabled={false}
                cacheEnabled={false}
                incognito={Platform.OS === 'ios'}
                allowFileAccess={false}
                allowUniversalAccessFromFileURLs={false}
                allowsInlineMediaPlayback={false}
                mediaPlaybackRequiresUserAction
                mixedContentMode="never"
                setSupportMultipleWindows={false}
                bounces={false}
                overScrollMode="never"
                scrollEnabled={isHeightCapped}
                nestedScrollEnabled={isHeightCapped}
                showsVerticalScrollIndicator={isHeightCapped}
                showsHorizontalScrollIndicator={false}
                onMessage={handleMessage}
                onShouldStartLoadWithRequest={handleShouldStartLoad}
                onError={handleWebViewError}
                onContentProcessDidTerminate={handleWebViewError}
                onRenderProcessGone={handleWebViewError}
                style={styles.webview}
            />
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        container: {
            width: '100%',
            overflow: 'hidden',
            backgroundColor: 'transparent',
        },
        webview: {
            flex: 1,
            backgroundColor: 'transparent',
        },
        fallbackText: {
            fontSize: 14,
            color: Colors.ink,
            lineHeight: 21,
        },
    });
