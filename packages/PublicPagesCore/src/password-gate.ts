/**
 * @fileoverview BrandKit-styled SSR passcode unlock document for password-protected MJ Pages.
 *
 * Renders a self-contained, zero-script, accessible HTML5 unlock gate styled exclusively from
 * the page's pinned BrandKit `--mj-page-*` CSS tokens. Contains ZERO protected page blocks,
 * spec JSON, variant overrides, or media URLs.
 * @module @memberjunction/public-pages-core
 */
import { CompileBrandKitCssVariables, type CompileBrandKitCssInput, type CompiledBrandKitCss } from './brand-css.js';
import { BuildPageCspHeader, GenerateCspNonce, IsValidCspNonce } from './csp.js';
import { EscapeAttribute, EscapeHtml, SanitizeUrl } from './escape.js';

/** Base stylesheet for the passcode unlock gate. Reads only `--mj-page-*` BrandKit tokens. */
export const PAGE_PASSWORD_GATE_CSS = [
    '*,*::before,*::after{box-sizing:border-box}',
    'html{-webkit-text-size-adjust:100%;height:100%}',
    'body{margin:0;min-height:100%;display:grid;place-items:center;padding:2rem 1.25rem;background:var(--mj-page-surface);color:var(--mj-page-text);font-family:var(--mj-page-font-body);line-height:1.5}',
    '.mjp-gate-card{width:100%;max-width:26rem;background:var(--mj-page-bg);border:1px solid var(--mj-page-border);border-radius:var(--mj-page-radius);padding:2.25rem 2rem;box-shadow:0 12px 32px rgba(15,23,42,.08)}',
    '.mjp-gate-brand{display:flex;align-items:center;justify-content:center;gap:.65rem;margin-bottom:1.5rem}',
    '.mjp-gate-logo{max-height:2.25rem;max-width:12rem;width:auto;height:auto;object-fit:contain}',
    '.mjp-gate-brand-name{font-weight:700;font-size:.95rem;letter-spacing:.02em;color:var(--mj-page-text-muted)}',
    '.mjp-gate-icon{width:3rem;height:3rem;margin:0 auto 1.25rem;border-radius:999px;display:grid;place-items:center;background:var(--mj-page-surface);border:1px solid var(--mj-page-border);color:var(--mj-page-primary)}',
    '.mjp-gate-icon svg{width:1.35rem;height:1.35rem;display:block}',
    '.mjp-gate-title{margin:0 0 .4rem;font-family:var(--mj-page-font-heading);font-size:1.5rem;line-height:1.25;text-align:center;color:var(--mj-page-text)}',
    '.mjp-gate-subtitle{margin:0 0 1.5rem;font-size:.95rem;text-align:center;color:var(--mj-page-text-muted)}',
    '.mjp-gate-form{display:grid;gap:1rem}',
    '.mjp-gate-field{display:grid;gap:.4rem}',
    '.mjp-gate-label{font-size:.875rem;font-weight:600;color:var(--mj-page-text)}',
    '.mjp-gate-input{width:100%;font:inherit;font-size:1rem;color:var(--mj-page-text);background:var(--mj-page-bg);border:1px solid var(--mj-page-border);border-radius:var(--mj-page-radius);padding:.7rem .85rem;transition:border-color .15s ease,box-shadow .15s ease}',
    '.mjp-gate-input:focus-visible{outline:2px solid var(--mj-page-primary);outline-offset:2px;border-color:var(--mj-page-primary)}',
    '.mjp-gate-hint{margin:0;padding:.65rem .85rem;font-size:.875rem;color:var(--mj-page-text-muted);background:var(--mj-page-surface);border:1px solid var(--mj-page-border);border-radius:var(--mj-page-radius)}',
    '.mjp-gate-hint strong{color:var(--mj-page-text);font-weight:600}',
    '.mjp-gate-error{margin:0;padding:.7rem .85rem;font-size:.875rem;font-weight:500;color:var(--mj-page-text);background:var(--mj-page-surface);border:1px solid var(--mj-page-primary);border-inline-start:3px solid var(--mj-page-primary);border-radius:var(--mj-page-radius)}',
    '.mjp-gate-submit{width:100%;font:inherit;font-weight:600;font-size:.975rem;padding:.75rem 1.25rem;cursor:pointer;border:2px solid var(--mj-page-primary);border-radius:var(--mj-page-button-radius);background:var(--mj-page-primary);color:var(--mj-page-on-primary);transition:opacity .15s ease}',
    '.mjp-gate-submit:hover{opacity:.92}',
    '.mjp-gate-submit:focus-visible{outline:2px solid var(--mj-page-primary);outline-offset:2px}',
    '@media (prefers-reduced-motion: reduce){*{transition:none!important}}',
].join('\n');

/** Input to {@link RenderPagePasswordGateDocument}. */
export interface RenderPagePasswordGateInput {
    /** Safe public title displayed on the unlock card (falls back to `'Protected Page'`). */
    Title: string;
    /** Form POST target (relative `/.../_unlock` path). */
    ActionUrl: string;
    /** Signed stateless CSRF token embedded in the form. */
    CsrfToken: string;
    /** Pinned BrandKit styling or already-compiled BrandKit CSS variables. */
    Brand?: CompileBrandKitCssInput | CompiledBrandKitCss | null;
    /** Optional brand display name shown above the page title. */
    BrandName?: string | null;
    /** Optional sanitized brand logo URL shown at the top of the card. */
    BrandLogoUrl?: string | null;
    /** Optional sanitized favicon URL. */
    FaviconUrl?: string | null;
    /** Optional non-secret hint displayed beneath the passcode input. */
    PasswordHint?: string | null;
    /** Optional error message (e.g., invalid passcode or rate-limit notice). */
    ErrorMessage?: string | null;
    /** Optional per-request CSP nonce; generated when omitted. */
    Nonce?: string;
    /** `frame-ancestors` CSP sources (default `'none'`). */
    FrameAncestors?: readonly string[];
    /** BCP-47 language tag for `<html lang>` (default `'en'`). */
    Lang?: string | null;
    /** Optional page identifier stamped as a data attribute for diagnostics (non-secret). */
    PageID?: string | null;
}

/** Output of {@link RenderPagePasswordGateDocument}. */
export interface RenderedPasswordGateDocument {
    Html: string;
    Nonce: string;
    ContentSecurityPolicy: string;
    Brand: CompiledBrandKitCss;
}

const LOCK_ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>' +
    '<path d="M7 11V7a5 5 0 0 1 10 0v4"></path>' +
    '</svg>';

function isCompiledBrand(brand: CompileBrandKitCssInput | CompiledBrandKitCss): brand is CompiledBrandKitCss {
    return 'CssText' in brand && 'Variables' in brand;
}

function sanitizeGateActionUrl(actionUrl: string): string {
    const trimmed = (actionUrl ?? '').trim();
    // Gate forms must submit only to a safe same-origin absolute path (`/…`) or relative path (`./…`).
    // Reject protocol-relative (`//`), traversal (`..`), backslashes, schemes (`:`), and control chars.
    if (
        (trimmed.startsWith('/') || trimmed.startsWith('./')) &&
        !trimmed.startsWith('//') &&
        !trimmed.includes('..') &&
        !trimmed.includes('\\') &&
        !trimmed.includes(':') &&
        !/[\r\n\u0000]/.test(trimmed)
    ) {
        return trimmed;
    }
    return './_unlock';
}

/**
 * Renders the BrandKit-styled SSR passcode unlock document.
 *
 * Security invariants:
 * - Zero scripts are emitted (`script-src 'none'` in CSP) — the form works natively over HTML POST.
 * - `<meta name="robots" content="noindex, nofollow">` is always emitted.
 * - Every text, hint, error, title, and attribute is strictly escaped.
 * - Never receives or emits any protected page blocks, spec JSON, or variant content.
 */
export function RenderPagePasswordGateDocument(input: RenderPagePasswordGateInput): RenderedPasswordGateDocument {
    const brandInput = input.Brand ?? {};
    const brand = isCompiledBrand(brandInput) ? brandInput : CompileBrandKitCssVariables(brandInput);
    const nonce = IsValidCspNonce(input.Nonce) ? input.Nonce : GenerateCspNonce();
    const title = (input.Title ?? '').trim() || 'Protected Page';
    const actionUrl = sanitizeGateActionUrl(input.ActionUrl);
    const lang = input.Lang && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(input.Lang) ? input.Lang : 'en';
    const logoUrl = SanitizeUrl(input.BrandLogoUrl ?? null, { AllowContactSchemes: false, AllowDataImages: true });
    const faviconUrl = SanitizeUrl(input.FaviconUrl ?? null, { AllowContactSchemes: false, AllowDataImages: true });
    const brandName = (input.BrandName ?? '').trim() || null;
    const hint = (input.PasswordHint ?? '').trim() || null;
    const errorMessage = (input.ErrorMessage ?? '').trim() || null;
    const css = `${brand.CssText}\n${PAGE_PASSWORD_GATE_CSS}`.replace(/\r\n?/g, '\n');

    // No executable inline scripts on the gate page: lock script-src down to 'none' while authorizing the inline <style> by nonce.
    const baseCsp = BuildPageCspHeader({
        Nonce: nonce,
        CspMode: 'nonce',
        FrameAncestors: input.FrameAncestors,
    });
    const csp = baseCsp.replace(/script-src [^;]+/, "script-src 'none'");

    const brandHeader =
        logoUrl || brandName
            ? `<div class="mjp-gate-brand">${
                  logoUrl ? `<img class="mjp-gate-logo" src="${EscapeAttribute(logoUrl)}" alt="${EscapeAttribute(brandName ?? title)}">` : ''
              }${brandName && !logoUrl ? `<span class="mjp-gate-brand-name">${EscapeHtml(brandName)}</span>` : ''}</div>`
            : '';

    const errorBlock = errorMessage
        ? `<div class="mjp-gate-error" role="alert" data-testid="mjp-gate-error">${EscapeHtml(errorMessage)}</div>`
        : '';

    const hintBlock = hint
        ? `<p class="mjp-gate-hint" id="mjp-passcode-hint" data-testid="mjp-gate-hint"><strong>Hint:</strong> ${EscapeHtml(hint)}</p>`
        : '';

    const describedBy = hint ? ' aria-describedby="mjp-passcode-hint"' : '';
    const bodyAttrs = ['class="mjp-page mjp-password-gate"', 'data-password-gate="true"'];
    if (input.PageID) {
        bodyAttrs.push(`data-page-id="${EscapeAttribute(input.PageID)}"`);
    }

    const html = [
        '<!DOCTYPE html>',
        `<html lang="${EscapeAttribute(lang)}">`,
        '<head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<title>${EscapeHtml(title)} — Passcode Required</title>`,
        '<meta name="robots" content="noindex, nofollow">',
        `<link rel="icon" href="${EscapeAttribute(faviconUrl ?? 'data:,')}">`,
        `<style nonce="${EscapeAttribute(nonce)}">${css}</style>`,
        '</head>',
        `<body ${bodyAttrs.join(' ')}>`,
        '<main class="mjp-gate-card" aria-labelledby="mjp-gate-title">',
        brandHeader,
        `<div class="mjp-gate-icon">${LOCK_ICON_SVG}</div>`,
        `<h1 class="mjp-gate-title" id="mjp-gate-title">${EscapeHtml(title)}</h1>`,
        '<p class="mjp-gate-subtitle">Enter the passcode to view this page.</p>',
        `<form class="mjp-gate-form" method="POST" action="${EscapeAttribute(actionUrl)}" autocomplete="off" data-testid="mjp-gate-form">`,
        `<input type="hidden" name="_csrf" value="${EscapeAttribute(input.CsrfToken)}">`,
        errorBlock,
        '<div class="mjp-gate-field">',
        '<label class="mjp-gate-label" for="mjp-passcode">Passcode</label>',
        `<input class="mjp-gate-input" id="mjp-passcode" name="passcode" type="password" required autofocus autocomplete="current-password" placeholder="Enter passcode" maxlength="100"${describedBy} data-testid="mjp-gate-input">`,
        '</div>',
        hintBlock,
        '<button class="mjp-gate-submit" type="submit" data-testid="mjp-gate-submit">Unlock Page</button>',
        '</form>',
        '</main>',
        '</body>',
        '</html>',
    ]
        .filter((line) => line.length > 0)
        .join('\n');

    return {
        Html: html,
        Nonce: nonce,
        ContentSecurityPolicy: csp,
        Brand: brand,
    };
}
