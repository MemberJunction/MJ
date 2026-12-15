/**
 * @fileoverview Strict iframe sandbox attribute & Content Security Policy generator
 * for opaque-origin interactive component hosting across HTTPS web hosts and packaged
 * `app://` Desktop/Mobile protocols.
 * @module @memberjunction/ng-react/sandbox
 */

import { IsNonEmptyString } from '@memberjunction/interactive-component-types';
import { SANDBOX_PROTOCOL_NAME } from './sandbox-protocol';

/**
 * The ONLY permitted token for the sandboxed `<iframe sandbox>` attribute.
 * Omitting `allow-same-origin` guarantees an opaque (`"null"`) origin isolated from
 * host cookies, storage, and DOM access.
 */
export const REQUIRED_SANDBOX_ATTRIBUTE = 'allow-scripts' as const;

/**
 * Sandbox attribute tokens explicitly forbidden because they break opaque-origin
 * isolation, enable top-level navigation hijacking, or permit form-based exfiltration.
 */
export const FORBIDDEN_SANDBOX_TOKENS = [
  'allow-same-origin',
  'allow-top-navigation',
  'allow-top-navigation-by-user-activation',
  'allow-top-navigation-to-custom-protocols',
  'allow-forms',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-modals',
  'allow-pointer-lock',
  'allow-downloads',
  'allow-storage-access-by-user-activation',
  'allow-orientation-lock',
  'allow-presentation',
] as const;

const FORBIDDEN_TOKEN_SET: ReadonlySet<string> = new Set(FORBIDDEN_SANDBOX_TOKENS);
const ALLOWED_CSP_PROTOCOLS: ReadonlySet<string> = new Set(['https:', 'app:']);
const VALID_NONCE_REGEX = /^[A-Za-z0-9+/=_-]+$/;
const CSP_INJECTION_CHAR_REGEX = /[;\r\n,'"`\\]/;
const BOOTSTRAP_NONCE_BYTE_LENGTH = 16; // 128-bit cryptographic nonce per W3C CSP Level 3 minimum entropy recommendation

/**
 * Minimal Web Crypto interface needed to generate cryptographic CSP nonces without
 * referencing bare global `window`.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SandboxCryptoProvider {
  getRandomValues(array: Uint8Array): Uint8Array;
}

/**
 * Error thrown when an unsafe sandbox token, disallowed protocol, or malformed CSP
 * directive is supplied to {@link SandboxFrameConfig} helpers.
 */
export class SandboxFrameConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxFrameConfigError';
  }
}

/**
 * Options for generating the sandboxed frame's strict Content Security Policy.
 */
export interface SandboxCspOptions {
  /** Validated `https://` or `app://` origins permitted to serve runtime scripts. */
  ScriptOrigins?: readonly string[];
  /** Validated `https://` or `app://` origins permitted to serve stylesheets. */
  StyleOrigins?: readonly string[];
  /** Validated `https://` or `app://` origins permitted to serve images. */
  ImgOrigins?: readonly string[];
  /** Validated `https://` or `app://` origins permitted to serve fonts. */
  FontOrigins?: readonly string[];
  /** Cryptographic nonce attached to caller-supplied runtime `<script nonce="...">` tags. */
  ScriptNonce?: string;
  /** Internal cryptographic nonce reserved for the inline port-transfer bootstrap `<script>`. */
  BootstrapScriptNonce?: string;
  /** Cryptographic nonce attached to inline `<style nonce="...">`. */
  StyleNonce?: string;
  /** Allows `'unsafe-inline'` in `style-src` when component libraries inject inline CSS. */
  AllowInlineStyles?: boolean;
  /** Allows `data:` URIs in `img-src` for inline SVG/PNG chart exports. */
  AllowDataImages?: boolean;
}

/**
 * Options for building a complete {@link SandboxFrameConfig}.
 */
export interface SandboxFrameConfigOptions extends SandboxCspOptions {
  /**
   * Optional explicit sandbox tokens requested by a caller. Any token other than
   * `'allow-scripts'` fails closed with {@link SandboxFrameConfigError}.
   */
  RequestedSandboxTokens?: readonly string[];
}

/**
 * Immutable security configuration applied to a sandboxed component `<iframe>`.
 */
export interface SandboxFrameConfig {
  readonly SandboxAttribute: typeof REQUIRED_SANDBOX_ATTRIBUTE;
  readonly ContentSecurityPolicy: string;
  readonly CspMetaTagHtml: string;
  readonly BootstrapScriptNonce?: string;
  readonly AllowNetworkEgress: false;
  readonly AllowSameOrigin: false;
  readonly AllowTopNavigation: false;
  readonly AllowForms: false;
}

/**
 * Options for generating the hardened HTML `srcdoc` document.
 */
export interface SandboxSrcDocOptions {
  readonly ChannelId: string;
  readonly Config: SandboxFrameConfig;
  readonly ScriptNonce?: string;
  readonly BootstrapScriptNonce?: string;
  readonly IncludeBootstrapScript?: boolean;
  readonly Title?: string;
  readonly ScriptUrls?: readonly string[];
  readonly StyleUrls?: readonly string[];
}

/**
 * Validates that requested sandbox tokens strictly resolve to `'allow-scripts'`,
 * failing closed if any forbidden or unrecognized token is present.
 */
export function ResolveSandboxAttribute(requestedTokens?: readonly string[]): typeof REQUIRED_SANDBOX_ATTRIBUTE {
  if (requestedTokens !== undefined) {
    if (!Array.isArray(requestedTokens) || requestedTokens.length === 0) {
      throw new SandboxFrameConfigError('Sandbox tokens must contain "allow-scripts" when explicitly specified.');
    }
    for (const rawToken of requestedTokens) {
      const token = typeof rawToken === 'string' ? rawToken.trim().toLowerCase() : '';
      if (FORBIDDEN_TOKEN_SET.has(token)) {
        throw new SandboxFrameConfigError(`Forbidden sandbox token "${token}" is never permitted.`);
      }
      if (token !== REQUIRED_SANDBOX_ATTRIBUTE) {
        throw new SandboxFrameConfigError(`Unsupported sandbox token "${rawToken}": only "${REQUIRED_SANDBOX_ATTRIBUTE}" is permitted.`);
      }
    }
  }
  return REQUIRED_SANDBOX_ATTRIBUTE;
}

/**
 * Validates a rendered `<iframe sandbox="...">` attribute string.
 */
export function ValidateSandboxAttribute(attributeValue: string): { Valid: boolean; Errors: string[] } {
  if (!IsNonEmptyString(attributeValue)) {
    return { Valid: false, Errors: ['sandbox attribute must not be empty.'] };
  }
  const tokens = attributeValue
    .trim()
    .split(/\s+/)
    .map((token) => token.toLowerCase());
  const errors: string[] = [];

  if (!tokens.includes(REQUIRED_SANDBOX_ATTRIBUTE)) {
    errors.push(`sandbox attribute must include "${REQUIRED_SANDBOX_ATTRIBUTE}".`);
  }
  for (const token of tokens) {
    if (FORBIDDEN_TOKEN_SET.has(token)) {
      errors.push(`Forbidden sandbox token "${token}" detected.`);
    } else if (token !== REQUIRED_SANDBOX_ATTRIBUTE) {
      errors.push(`Unexpected sandbox token "${token}"; only "${REQUIRED_SANDBOX_ATTRIBUTE}" is allowed.`);
    }
  }
  return { Valid: errors.length === 0, Errors: errors };
}

/**
 * Parses and validates a single CSP source origin, permitting only `https://`
 * and packaged `app://` Desktop/Mobile protocols.
 */
export function ParseAndValidateSandboxOrigin(rawOrigin: string): string {
  if (!IsNonEmptyString(rawOrigin)) {
    throw new SandboxFrameConfigError('CSP origin must be a non-empty string.');
  }
  const trimmed = rawOrigin.trim();
  if (CSP_INJECTION_CHAR_REGEX.test(trimmed) || /\s/.test(trimmed) || trimmed.includes('*')) {
    throw new SandboxFrameConfigError(`CSP origin "${trimmed}" contains disallowed characters or wildcards.`);
  }
  if (trimmed.includes('..') || /%2e/i.test(trimmed)) {
    throw new SandboxFrameConfigError(`CSP origin "${trimmed}" contains disallowed path traversal segments.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SandboxFrameConfigError(`Invalid CSP origin URL "${trimmed}".`);
  }

  if (!ALLOWED_CSP_PROTOCOLS.has(parsed.protocol)) {
    throw new SandboxFrameConfigError(`Unsupported CSP origin protocol "${parsed.protocol}" in "${trimmed}". Only https:// and app:// are allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new SandboxFrameConfigError(`CSP origin "${trimmed}" must not include embedded credentials.`);
  }
  if (!parsed.host) {
    throw new SandboxFrameConfigError(`CSP origin "${trimmed}" must specify a host.`);
  }
  if (parsed.search || parsed.hash) {
    throw new SandboxFrameConfigError(`CSP origin "${trimmed}" must not include query or fragment components.`);
  }

  const normalizedHost = parsed.host.toLowerCase();
  const pathPart = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
  return `${parsed.protocol}//${normalizedHost}${pathPart}`;
}

/**
 * Validates a CSP nonce token to prevent header/attribute injection.
 */
export function ValidateCspNonce(nonce: string): string {
  if (!IsNonEmptyString(nonce)) {
    throw new SandboxFrameConfigError('CSP nonce must be a non-empty string.');
  }
  const trimmed = nonce.trim();
  if (!VALID_NONCE_REGEX.test(trimmed)) {
    throw new SandboxFrameConfigError('CSP nonce contains invalid characters.');
  }
  return trimmed;
}

/**
 * Generates a 128-bit cryptographic CSP nonce suitable for `<script nonce="...">`.
 */
export function GenerateSandboxNonce(cryptoProvider?: SandboxCryptoProvider): string {
  const provider = cryptoProvider ?? (typeof globalThis !== 'undefined' ? globalThis.crypto : undefined);
  if (!provider || typeof provider.getRandomValues !== 'function') {
    throw new SandboxFrameConfigError('Cryptographic random generator is unavailable for sandbox CSP nonce.');
  }
  const bytes = new Uint8Array(BOOTSTRAP_NONCE_BYTE_LENGTH);
  provider.getRandomValues(bytes);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function normalizeOriginList(origins?: readonly string[]): string[] {
  if (!origins || origins.length === 0) {
    return [];
  }
  const unique = new Set<string>();
  for (const origin of origins) {
    unique.add(ParseAndValidateSandboxOrigin(origin));
  }
  return Array.from(unique);
}

function buildDirectiveValue(tokens: readonly string[]): string {
  return tokens.length > 0 ? tokens.join(' ') : "'none'";
}

function collectValidatedScriptNonces(scriptNonce?: string, bootstrapNonce?: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [scriptNonce, bootstrapNonce]) {
    if (candidate !== undefined) {
      const validated = ValidateCspNonce(candidate);
      if (!seen.has(validated)) {
        seen.add(validated);
        tokens.push(`'nonce-${validated}'`);
      }
    }
  }
  return tokens;
}

/**
 * Generates a strict Content Security Policy string enforcing zero network egress
 * (`connect-src 'none'`), zero nested frames (`frame-src 'none'`), zero form submissions
 * (`form-action 'none'`), zero base-URI hijacking (`base-uri 'none'`), and zero plugin
 * execution (`object-src 'none'`), while supporting HTTPS and `app://` asset origins.
 */
export function BuildSandboxCspString(options: SandboxCspOptions = {}): string {
  const scriptTokens = [...collectValidatedScriptNonces(options.ScriptNonce, options.BootstrapScriptNonce), ...normalizeOriginList(options.ScriptOrigins)];

  const styleTokens: string[] = [];
  if (options.StyleNonce !== undefined) {
    styleTokens.push(`'nonce-${ValidateCspNonce(options.StyleNonce)}'`);
  }
  if (options.AllowInlineStyles === true) {
    styleTokens.push("'unsafe-inline'");
  }
  styleTokens.push(...normalizeOriginList(options.StyleOrigins));

  const imgTokens: string[] = [...normalizeOriginList(options.ImgOrigins)];
  if (options.AllowDataImages === true) {
    imgTokens.push('data:');
  }

  const fontTokens: string[] = [...normalizeOriginList(options.FontOrigins)];

  const directives: string[] = [
    "default-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    `script-src ${buildDirectiveValue(scriptTokens)}`,
    `style-src ${buildDirectiveValue(styleTokens)}`,
    `img-src ${buildDirectiveValue(imgTokens)}`,
    `font-src ${buildDirectiveValue(fontTokens)}`,
  ];

  return directives.join('; ');
}

/**
 * Escapes text for safe embedding inside an HTML double-quoted attribute value.
 */
export function EscapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Builds the complete immutable {@link SandboxFrameConfig} for an opaque-origin iframe.
 */
export function BuildSandboxFrameConfig(options: SandboxFrameConfigOptions = {}): SandboxFrameConfig {
  const sandboxAttribute = ResolveSandboxAttribute(options.RequestedSandboxTokens);
  const bootstrapNonce = options.BootstrapScriptNonce !== undefined ? ValidateCspNonce(options.BootstrapScriptNonce) : undefined;
  const csp = BuildSandboxCspString(options);
  const cspMetaTagHtml = `<meta http-equiv="Content-Security-Policy" content="${EscapeHtmlAttribute(csp)}">`;

  return Object.freeze({
    SandboxAttribute: sandboxAttribute,
    ContentSecurityPolicy: csp,
    CspMetaTagHtml: cspMetaTagHtml,
    ...(bootstrapNonce !== undefined ? { BootstrapScriptNonce: bootstrapNonce } : {}),
    AllowNetworkEgress: false as const,
    AllowSameOrigin: false as const,
    AllowTopNavigation: false as const,
    AllowForms: false as const,
  });
}

function validateAssetUrls(urls: readonly string[] | undefined): string[] {
  if (!urls || urls.length === 0) {
    return [];
  }
  const validated: string[] = [];
  for (const raw of urls) {
    if (!IsNonEmptyString(raw)) {
      throw new SandboxFrameConfigError('Asset URL in srcdoc must be a non-empty string.');
    }
    const trimmed = raw.trim();
    if (CSP_INJECTION_CHAR_REGEX.test(trimmed) || /\s/.test(trimmed)) {
      throw new SandboxFrameConfigError(`Asset URL "${trimmed}" contains invalid characters.`);
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new SandboxFrameConfigError(`Invalid asset URL "${trimmed}" for sandbox srcdoc.`);
    }
    if (!ALLOWED_CSP_PROTOCOLS.has(parsed.protocol)) {
      throw new SandboxFrameConfigError(`Unsupported asset URL protocol "${parsed.protocol}" in "${trimmed}".`);
    }
    validated.push(parsed.toString());
  }
  return validated;
}

function ensureCspHasScriptNonce(csp: string, nonce: string): string {
  const nonceToken = `'nonce-${nonce}'`;
  const directives = csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  let foundScriptSrc = false;

  const updated = directives.map((directive) => {
    const tokens = directive.split(/\s+/);
    if (tokens[0] !== 'script-src') {
      return directive;
    }
    foundScriptSrc = true;
    if (tokens.includes(nonceToken)) {
      return directive;
    }
    const nonNoneTokens = tokens.slice(1).filter((token) => token !== "'none'");
    return ['script-src', nonceToken, ...nonNoneTokens].join(' ');
  });

  if (!foundScriptSrc) {
    updated.push(`script-src ${nonceToken}`);
  }
  return updated.join('; ');
}

function resolveBootstrapNonce(options: SandboxSrcDocOptions): string {
  const candidate = options.BootstrapScriptNonce ?? options.Config.BootstrapScriptNonce ?? options.ScriptNonce;
  return candidate !== undefined ? ValidateCspNonce(candidate) : GenerateSandboxNonce();
}

function buildBootstrapScriptHtml(channelId: string, scriptNonce: string): string {
  const nonce = ValidateCspNonce(scriptNonce);
  const safeChannelJson = JSON.stringify(channelId).replace(/</g, '\\u003c');
  const safeProtoJson = JSON.stringify(SANDBOX_PROTOCOL_NAME).replace(/</g, '\\u003c');

  return `<script nonce="${EscapeHtmlAttribute(nonce)}">
(function () {
  var expectedChannel = ${safeChannelJson};
  var expectedProtocol = ${safeProtoJson};
  window.addEventListener('message', function onPortTransfer(event) {
    if (!event || !event.data || event.data.Protocol !== expectedProtocol) return;
    if (event.data.ChannelId !== expectedChannel || event.data.Type !== 'port-transfer') return;
    var port = event.ports && event.ports[0];
    if (!port) return;
    window.removeEventListener('message', onPortTransfer);
    window.__mjSandboxPort = port;
    if (typeof port.start === 'function') port.start();
  });
})();
</script>`;
}

/**
 * Generates a CSP-hardened HTML5 `srcdoc` payload for `<iframe sandbox="allow-scripts">`.
 */
export function BuildSandboxSrcDocHtml(options: SandboxSrcDocOptions): string {
  if (!IsNonEmptyString(options.ChannelId)) {
    throw new SandboxFrameConfigError('BuildSandboxSrcDocHtml requires a non-empty ChannelId.');
  }
  const sandboxCheck = ValidateSandboxAttribute(options.Config.SandboxAttribute);
  if (!sandboxCheck.Valid) {
    throw new SandboxFrameConfigError(sandboxCheck.Errors.join(' '));
  }

  const safeTitle = EscapeHtmlAttribute(options.Title ?? 'MemberJunction Sandboxed Component');
  const styleLinks = validateAssetUrls(options.StyleUrls)
    .map((url) => `<link rel="stylesheet" href="${EscapeHtmlAttribute(url)}">`)
    .join('\n  ');
  const scriptTags = validateAssetUrls(options.ScriptUrls)
    .map((url) => `<script src="${EscapeHtmlAttribute(url)}"></script>`)
    .join('\n  ');

  const includeBootstrap = options.IncludeBootstrapScript !== false;
  let cspMetaTagHtml = options.Config.CspMetaTagHtml;
  let bootstrapScript = '';
  if (includeBootstrap) {
    const bootstrapNonce = resolveBootstrapNonce(options);
    const effectiveCsp = ensureCspHasScriptNonce(options.Config.ContentSecurityPolicy, bootstrapNonce);
    if (effectiveCsp !== options.Config.ContentSecurityPolicy) {
      cspMetaTagHtml = `<meta http-equiv="Content-Security-Policy" content="${EscapeHtmlAttribute(effectiveCsp)}">`;
    }
    bootstrapScript = buildBootstrapScriptHtml(options.ChannelId.trim(), bootstrapNonce);
  }

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    `  ${cspMetaTagHtml}`,
    '  <meta name="referrer" content="no-referrer">',
    `  <title>${safeTitle}</title>`,
    styleLinks ? `  ${styleLinks}` : '',
    '</head>',
    '<body>',
    '  <div id="mj-sandbox-root"></div>',
    scriptTags ? `  ${scriptTags}` : '',
    bootstrapScript ? `  ${bootstrapScript}` : '',
    '</body>',
    '</html>',
  ]
    .filter((line) => line.length > 0)
    .join('\n');
}
