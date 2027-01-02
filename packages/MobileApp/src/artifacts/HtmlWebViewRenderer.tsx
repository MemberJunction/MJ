/**
 * @fileoverview Safe, sandboxed WebView renderer for rich HTML / SVG / interactive HTML
 * artifacts with responsive mobile viewport scaling and automatic height measurement.
 *
 * Plain text-only HTML fragments can still use {@link HtmlRenderer}, whereas full HTML
 * documents, styled reports, SVG visualizations, and interactive HTML/CSS/JS artifacts
 * render faithfully inside this sandboxed WebView with strict navigation guards and
 * responsive mobile viewport scaling.
 */

import { createElement, useCallback, useMemo, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { IsSafeExternalUrl, OpenSafeExternalUrl } from '@/artifacts/safe-url';
import { UseTheme, UseThemedStyles } from '@/theme/ThemeContext';
import { Radius, type MobileColorPalette } from '@/theme/tokens';

/** Minimum initial height (px) before the document reports its content height. */
const INITIAL_HTML_WEBVIEW_HEIGHT = 280; // Prevents collapsed 0px WebView flash before ResizeObserver fires

/**
 * Maximum auto-expanded height (px) before the WebView switches to internal scrolling.
 * Prevents runaway tall HTML reports from allocating multi-megabyte GPU backing textures
 * while keeping the entire document reachable via scrolling.
 */
const MAX_HTML_WEBVIEW_HEIGHT = 3600; // Caps backing surface height; WebView enables internal scrolling past this height

/**
 * Strict Content Security Policy injected at byte 0 of the wrapper document's `<head>`
 * before any artifact markup is parsed:
 * - Blocks all network egress (`default-src 'none'`, `connect-src 'none'`, `img-src data: blob:`)
 * - Blocks nested frames, plugins, base-URL hijacking, and form submissions
 * - Allows inline styles/scripts so self-contained HTML reports/charts render offline
 */
const SANDBOX_CSP =
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

/** Props for {@link HtmlWebViewRenderer}. */
export interface HtmlWebViewRendererProps {
    /** Raw HTML or SVG document/fragment string. */
    readonly Html: string;
    /** Optional fixed/minimum height override. */
    readonly MinHeight?: number;
}

/**
 * Extracts embeddable body/style/script markup from an arbitrary HTML document or fragment
 * while stripping outer document envelope tags (`<!doctype>`, `<html>`, `<head>`, `<body>`)
 * and `<meta http-equiv="refresh">` redirect directives so the caller's wrapper `<head>`
 * (and its leading CSP `<meta>`) ALWAYS executes before any byte of artifact markup.
 */
function stripOuterDocumentEnvelope(rawHtml: string): string {
    return rawHtml
        .replace(/<!doctype\b[^>]*>/gi, '')
        .replace(/<meta\b[^>]*http-equiv\s*=\s*(['"]?)\s*refresh\s*\1[^>]*>/gi, '')
        .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '');
}

/**
 * Wraps raw HTML or SVG markup in a controlled wrapper document whose `<head>` starts with
 * the strict {@link SANDBOX_CSP} directive before any artifact markup or scripts appear,
 * followed by responsive mobile viewport/theme defaults and a `ResizeObserver` height reporter.
 */
export function BuildSandboxedHtmlDocument(
    rawHtml: string,
    palette: Pick<MobileColorPalette, 'bg' | 'surface' | 'ink' | 'ink2' | 'line2' | 'brand'>,
): string {
    const innerMarkup = stripOuterDocumentEnvelope(rawHtml.trim());
    const heightReporter = `<script>
(function(){
  function sendHeight(){
    try {
      var h = Math.max(
        document.body ? document.body.scrollHeight : 0,
        document.documentElement ? document.documentElement.scrollHeight : 0
      );
      if (h > 0 && window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'height', height: Math.ceil(h) }));
      }
    } catch (_) {}
  }
  window.addEventListener('load', sendHeight);
  if (typeof ResizeObserver !== 'undefined' && document.documentElement) {
    new ResizeObserver(sendHeight).observe(document.documentElement);
  }
  setTimeout(sendHeight, 60);
  setTimeout(sendHeight, 250);
})();
</script>`;

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    max-width: 100%;
    overflow-x: auto;
    background: ${palette.surface};
    color: ${palette.ink};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.5;
    -webkit-text-size-adjust: 100%;
  }
  body { padding: 12px; }
  img, svg, canvas, video { max-width: 100%; height: auto; }
  table { border-collapse: collapse; max-width: 100%; display: block; overflow-x: auto; }
  th, td { border: 1px solid ${palette.line2}; padding: 6px 8px; text-align: left; }
  a { color: ${palette.brand}; }
  pre, code { overflow-x: auto; }
</style>
</head>
<body>${innerMarkup}${heightReporter}</body>
</html>`;
}

/**
 * Navigation policy evaluated for every `onShouldStartLoadWithRequest` callback.
 * Exported for direct unit testing.
 *
 * - Allows ONLY `about:blank` (initial HTML load) to navigate inside the WebView.
 * - Blocks `data:`, `javascript:`, `blob:`, `file:`, and sub-frame redirects so
 *   untrusted artifact scripts can NEVER escape the sandbox CSP.
 * - Delegates `http:`/`https:` URLs to the system browser ONLY for user-initiated
 *   top-frame clicks (`isTopFrame === true` and, on iOS, `navigationType === 'click'`).
 */
export function EvaluateHtmlWebViewNavigation(
    request: Pick<ShouldStartLoadRequest, 'url' | 'isTopFrame' | 'navigationType'>,
): 'allow' | 'open-external' | 'block' {
    const url = (request.url ?? '').trim();
    if (url === 'about:blank' || url.startsWith('about:blank#')) {
        return 'allow';
    }
    if (IsSafeExternalUrl(url)) {
        const isTopFrame = request.isTopFrame === true;
        const isUserClick = request.navigationType === 'click';
        if (isTopFrame && isUserClick) {
            return 'open-external';
        }
    }
    return 'block';
}

/**
 * Returns `true` when raw HTML content benefits from a real sandboxed WebView
 * (contains `<style>`, `<script>`, `<svg>`, `<canvas>`, `<!doctype`, `<html>`, or inline styles).
 */
export function ShouldUseHtmlWebView(html: string): boolean {
    const trimmed = html.trim();
    if (!trimmed) return false;
    return /<(?:!doctype\s+html|html|head|style|script|svg|canvas|iframe)\b|style\s*=/i.test(trimmed);
}

/**
 * Renders HTML/SVG artifacts inside a sandboxed React Native `WebView` with responsive
 * viewport scaling, strict CSP enforcement, safe user-click link delegation, and
 * automatic height sizing (switching to internal scrolling when content exceeds the height cap).
 */
export function HtmlWebViewRenderer({ Html, MinHeight = INITIAL_HTML_WEBVIEW_HEIGHT }: HtmlWebViewRendererProps) {
    const { Colors } = UseTheme();
    const styles = UseThemedStyles(createStyles);
    const [height, setHeight] = useState<number>(MinHeight);
    const [isHeightCapped, setIsHeightCapped] = useState<boolean>(false);

    const documentHtml = useMemo(() => BuildSandboxedHtmlDocument(Html, Colors), [Html, Colors]);

    const handleMessage = useCallback(
        (event: WebViewMessageEvent) => {
            try {
                const msg = JSON.parse(event.nativeEvent.data) as { type?: unknown; height?: unknown };
                if (msg.type === 'height' && typeof msg.height === 'number' && Number.isFinite(msg.height)) {
                    const desired = Math.max(MinHeight, msg.height + 8);
                    const capped = desired > MAX_HTML_WEBVIEW_HEIGHT;
                    setHeight(capped ? MAX_HTML_WEBVIEW_HEIGHT : desired);
                    setIsHeightCapped(capped);
                }
            } catch {
                // Ignore malformed messages from embedded HTML.
            }
        },
        [MinHeight],
    );

    const handleShouldStartLoad = useCallback((request: ShouldStartLoadRequest) => {
        const decision = EvaluateHtmlWebViewNavigation(request);
        if (decision === 'allow') {
            return true;
        }
        if (decision === 'open-external') {
            OpenSafeExternalUrl(request.url);
        }
        return false;
    }, []);

    if (Platform.OS === 'web') {
        return (
            <View style={[styles.container, { height: Math.max(MinHeight, 360) }]} testID="html-webview-renderer">
                {createElement('iframe', {
                    srcDoc: documentHtml,
                    sandbox: 'allow-scripts',
                    title: 'HTML Artifact',
                    style: { width: '100%', height: '100%', border: 'none', backgroundColor: 'transparent' },
                })}
            </View>
        );
    }

    return (
        <View style={[styles.container, { height }]} testID="html-webview-renderer">
            {/* originWhitelist={['*']} ensures react-native-webview routes EVERY scheme/URL through
                onShouldStartLoadWithRequest instead of auto-calling Linking.openURL on non-matching URLs. */}
            <WebView
                originWhitelist={['*']}
                source={{ html: documentHtml }}
                javaScriptEnabled
                domStorageEnabled={false}
                allowFileAccess={false}
                allowsInlineMediaPlayback
                setSupportMultipleWindows={false}
                scrollEnabled={isHeightCapped}
                nestedScrollEnabled={isHeightCapped}
                showsVerticalScrollIndicator={isHeightCapped}
                onMessage={handleMessage}
                onShouldStartLoadWithRequest={handleShouldStartLoad}
                style={styles.webview}
            />
        </View>
    );
}

const createStyles = (Colors: MobileColorPalette) =>
    StyleSheet.create({
        container: {
            width: '100%',
            backgroundColor: Colors.surface,
            borderRadius: Radius.lg,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: Colors.line2,
            overflow: 'hidden',
        },
        webview: {
            flex: 1,
            backgroundColor: 'transparent',
        },
    });
