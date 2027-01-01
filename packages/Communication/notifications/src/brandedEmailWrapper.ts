import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { LogError } from '@memberjunction/core';
import {
    BrandKitEngine,
    type MJBrandKitEntity,
    type MJUserNotificationTypeEntity,
    type ResolvedBrandKit,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';

export type BrandKitResolutionSource = 'override' | 'type' | 'company' | 'org' | 'fallback';

export interface NotificationBrandKitResolution {
    readonly Source: BrandKitResolutionSource;
    readonly BrandKitID: string | null;
    readonly BrandKitName: string;
    readonly Resolved: ResolvedBrandKit | null;
    readonly Warnings: string[];
}

export interface BrandedEmailLogo {
    readonly Src: string;
    readonly Alt: string;
    readonly IsSvg: boolean;
}

export interface WrapNotificationEmailInput {
    readonly Subject: string;
    readonly InnerHtml: string;
    readonly PlainText: string;
    readonly InboxUrl?: string | null;
    readonly CtaLabel?: string;
    readonly BrandKitResolution: NotificationBrandKitResolution;
    readonly WrapInBrandKit: boolean;
    /** Optional resolved logo override (for example `cid:mj-brand-logo` when attached inline). */
    readonly LogoOverride?: BrandedEmailLogo | null;
    /** Optional footer disclaimer text. */
    readonly FooterText?: string | null;
}

export interface WrappedNotificationEmailResult {
    readonly HtmlBody: string;
    readonly TextBody: string;
    readonly Warnings: string[];
}

const DEFAULT_PRIMARY_COLOR = '#2563EB';
const DEFAULT_TEXT_COLOR = '#111827';
const DEFAULT_MUTED_COLOR = '#6B7280';
const DEFAULT_BG_COLOR = '#F3F4F6';
const DEFAULT_SURFACE_COLOR = '#FFFFFF';
const DEFAULT_BORDER_COLOR = '#E5E7EB';
const DEFAULT_FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SVG_EMAIL_WARNING =
    'Brand Kit logo is an SVG image, which is blocked or unsupported by Outlook, Gmail, and Apple Mail. Upload or link a PNG or WebP logo for reliable email rendering.';

/**
 * Returns true when an image URL or MIME type represents an SVG asset.
 */
export function IsSvgImageUrlOrMime(url?: string | null, mimeType?: string | null): boolean {
    if (mimeType && mimeType.trim().toLowerCase().includes('svg')) {
        return true;
    }
    if (!url) {
        return false;
    }
    const trimmed = url.trim().toLowerCase();
    if (trimmed.startsWith('data:image/svg')) {
        return true;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.pathname.endsWith('.svg') || parsed.pathname.endsWith('.svgz');
    } catch {
        const queryIdx = trimmed.indexOf('?');
        const hashIdx = trimmed.indexOf('#');
        let pathEnd = trimmed.length;
        if (queryIdx !== -1 && queryIdx < pathEnd) {
            pathEnd = queryIdx;
        }
        if (hashIdx !== -1 && hashIdx < pathEnd) {
            pathEnd = hashIdx;
        }
        const pathOnly = trimmed.slice(0, pathEnd);
        return pathOnly.endsWith('.svg') || pathOnly.endsWith('.svgz');
    }
}

/**
 * Escapes HTML special characters for safe interpolation inside email templates.
 */
export function EscapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Validates that a CSS color value is a safe hex color (`#rgb` or `#rrggbb`) before inlining in email HTML.
 */
export function SanitizeEmailHexColor(color: string | null | undefined, fallback: string): string {
    if (!color) {
        return fallback;
    }
    const trimmed = color.trim();
    if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) {
        return trimmed;
    }
    return fallback;
}

/**
 * Resolves which Brand Kit should wrap a notification email using the locked precedence order:
 * `explicit override` -> `type.BrandKitID` -> `company default kit` -> `org-wide default kit` -> `neutral fallback`.
 */
export async function ResolveNotificationBrandKit(
    type: MJUserNotificationTypeEntity | null | undefined,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
    overrideBrandKitId?: string | null,
    companyId?: string | null,
): Promise<NotificationBrandKitResolution> {
    const warnings: string[] = [];
    try {
        const engine = BrandKitEngine.Instance;
        if (!engine.Loaded) {
            await engine.Config(false, contextUser, provider);
        }

        const explicitOverride = overrideBrandKitId?.trim() || null;
        if (explicitOverride) {
            const resolved = await engine.ResolveBrandKit({ brandKitId: explicitOverride });
            if (resolved) {
                return {
                    Source: 'override',
                    BrandKitID: resolved.BrandKit.ID,
                    BrandKitName: resolved.BrandKit.Name,
                    Resolved: resolved,
                    Warnings: warnings,
                };
            }
            warnings.push(`Requested Brand Kit override '${explicitOverride}' was not found; falling back.`);
        }

        const typeKitId = type?.BrandKitID?.trim() || null;
        if (typeKitId) {
            const resolved = await engine.ResolveBrandKit({ brandKitId: typeKitId });
            if (resolved) {
                return {
                    Source: 'type',
                    BrandKitID: resolved.BrandKit.ID,
                    BrandKitName: resolved.BrandKit.Name,
                    Resolved: resolved,
                    Warnings: warnings,
                };
            }
            warnings.push(`Notification type Brand Kit '${typeKitId}' was not found; falling back to default kit.`);
        }

        const kits: readonly MJBrandKitEntity[] = engine.BrandKits ?? [];
        const normalizedCompanyId = companyId?.trim() || null;
        if (normalizedCompanyId) {
            const companyDefault = kits.find(
                (k) => k.IsDefault && k.CompanyID != null && UUIDsEqual(k.CompanyID, normalizedCompanyId),
            );
            if (companyDefault) {
                const resolved = await engine.ResolveBrandKit({ brandKitId: companyDefault.ID });
                if (resolved) {
                    return {
                        Source: 'company',
                        BrandKitID: resolved.BrandKit.ID,
                        BrandKitName: resolved.BrandKit.Name,
                        Resolved: resolved,
                        Warnings: warnings,
                    };
                }
            }
        }

        const orgDefault = kits.find((k) => k.IsDefault && k.CompanyID == null);
        if (orgDefault) {
            const resolved = await engine.ResolveBrandKit({ brandKitId: orgDefault.ID });
            if (resolved) {
                return {
                    Source: 'org',
                    BrandKitID: resolved.BrandKit.ID,
                    BrandKitName: resolved.BrandKit.Name,
                    Resolved: resolved,
                    Warnings: warnings,
                };
            }
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`[BrandedEmailWrapper] Failed to resolve Brand Kit: ${msg}`);
        warnings.push(`Brand Kit lookup failed (${msg}); using neutral email fallback.`);
    }

    return {
        Source: 'fallback',
        BrandKitID: null,
        BrandKitName: 'Neutral Fallback',
        Resolved: null,
        Warnings: warnings,
    };
}

/**
 * Renders a clean, readable inner HTML + plain-text body when a notification type
 * does not configure a custom `EmailTemplateID`.
 */
export function RenderFallbackNotificationEmailBody(
    title: string,
    message: string,
): { Html: string; Text: string } {
    const safeTitle = EscapeHtml(title.trim() || 'Notification');
    const paragraphs = (message || '')
        .split(/\r?\n\s*\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
    const htmlParagraphs =
        paragraphs.length > 0
            ? paragraphs
                  .map(
                      (p) =>
                          `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.55;color:${DEFAULT_TEXT_COLOR};">${EscapeHtml(p).replace(/\r?\n/g, '<br />')}</p>`,
                  )
                  .join('\n')
            : `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.55;color:${DEFAULT_TEXT_COLOR};">${safeTitle}</p>`;

    return {
        Html: `<h2 style="margin:0 0 14px 0;font-size:20px;line-height:1.3;font-weight:600;color:${DEFAULT_TEXT_COLOR};">${safeTitle}</h2>\n${htmlParagraphs}`,
        Text: `${title.trim()}\n\n${message.trim()}`.trim(),
    };
}

/**
 * Wraps notification email content in a table-based, 600px max-width, 100% inline-CSS,
 * dark-mode-safe Brand Kit email chrome with an optional single-click `"Open in Inbox"` CTA.
 */
export function WrapNotificationEmailHtml(input: WrapNotificationEmailInput): WrappedNotificationEmailResult {
    const warnings = [...input.BrandKitResolution.Warnings];
    const safeInboxUrl = sanitizeExternalHref(input.InboxUrl);
    const ctaLabel = input.CtaLabel?.trim() || 'Open in Inbox';
    const textBody = safeInboxUrl
        ? `${input.PlainText.trim()}\n\n${ctaLabel}: ${safeInboxUrl}`.trim()
        : input.PlainText.trim();

    if (!input.WrapInBrandKit) {
        const unwrappedHtml = safeInboxUrl
            ? `${input.InnerHtml}\n<p style="margin:20px 0 0 0;"><a href="${EscapeHtml(safeInboxUrl)}" style="color:${DEFAULT_PRIMARY_COLOR};font-weight:600;">${EscapeHtml(ctaLabel)}</a></p>`
            : input.InnerHtml;
        return {
            HtmlBody: unwrappedHtml,
            TextBody: textBody,
            Warnings: warnings,
        };
    }

    const resolved = input.BrandKitResolution.Resolved;
    const palette = resolved?.Style?.Palette ?? [];
    const primaryColor = SanitizeEmailHexColor(
        findPaletteColor(palette, ['primary', 'brand', 'accent']),
        DEFAULT_PRIMARY_COLOR,
    );
    const surfaceColor = SanitizeEmailHexColor(
        findPaletteColor(palette, ['surface', 'background', 'card']),
        DEFAULT_SURFACE_COLOR,
    );
    const textColor = SanitizeEmailHexColor(
        findPaletteColor(palette, ['text', 'foreground', 'ink']),
        DEFAULT_TEXT_COLOR,
    );
    const brandName = resolved?.Brand?.Name?.trim() || resolved?.BrandKit?.Name?.trim() || 'MemberJunction';

    const logo = resolveEmailLogo(input.LogoOverride, resolved, brandName);
    let logoHtml = '';
    if (logo) {
        if (logo.IsSvg) {
            warnings.push(SVG_EMAIL_WARNING);
        } else {
            logoHtml = `<img src="${EscapeHtml(logo.Src)}" alt="${EscapeHtml(logo.Alt)}" width="140" style="display:block;max-height:40px;width:auto;max-width:180px;border:0;outline:none;text-decoration:none;" />`;
        }
    }
    if (!logoHtml) {
        logoHtml = `<span style="font-family:${DEFAULT_FONT_STACK};font-size:16px;font-weight:700;color:${textColor};letter-spacing:-0.01em;">${EscapeHtml(brandName)}</span>`;
    }

    const ctaBlock = safeInboxUrl
        ? `
          <tr>
            <td style="padding:8px 32px 28px 32px;" align="left">
              <!--[if mso]>
              <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${EscapeHtml(safeInboxUrl)}" style="height:42px;v-text-anchor:middle;width:190px;" arcsize="14%" stroke="f" fillcolor="${primaryColor}">
                <w:anchorlock/>
                <center style="color:#ffffff;font-family:sans-serif;font-size:14px;font-weight:600;">${EscapeHtml(ctaLabel)}</center>
              </v:roundrect>
              <![endif]-->
              <!--[if !mso]><!-->
              <a href="${EscapeHtml(safeInboxUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:${primaryColor};color:#ffffff;font-family:${DEFAULT_FONT_STACK};font-size:14px;font-weight:600;line-height:20px;text-decoration:none;padding:11px 22px;border-radius:6px;">
                ${EscapeHtml(ctaLabel)}
              </a>
              <!--<![endif]-->
            </td>
          </tr>`
        : '';

    const footerCopy =
        input.FooterText?.trim() ||
        `Sent by ${brandName}. Manage your notification preferences in Unified Inbox.`;

    const htmlBody = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>${EscapeHtml(input.Subject)}</title>
</head>
<body bgcolor="${DEFAULT_BG_COLOR}" style="margin:0;padding:0;background-color:${DEFAULT_BG_COLOR};font-family:${DEFAULT_FONT_STACK};color:${textColor};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${DEFAULT_BG_COLOR}" style="width:100%;background-color:${DEFAULT_BG_COLOR};border-collapse:collapse;">
    <tr>
      <td align="center" style="padding:24px 16px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" bgcolor="${surfaceColor}" style="width:100%;max-width:600px;background-color:${surfaceColor};border:1px solid ${DEFAULT_BORDER_COLOR};border-radius:10px;border-collapse:separate;overflow:hidden;">
          <tr>
            <td style="height:4px;line-height:4px;font-size:0;background-color:${primaryColor};">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:22px 32px 16px 32px;border-bottom:1px solid ${DEFAULT_BORDER_COLOR};">
              ${logoHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:24px 32px 16px 32px;font-family:${DEFAULT_FONT_STACK};font-size:15px;line-height:1.55;color:${textColor};">
              ${input.InnerHtml}
            </td>
          </tr>
          ${ctaBlock}
          <tr>
            <td style="padding:16px 32px 22px 32px;border-top:1px solid ${DEFAULT_BORDER_COLOR};font-family:${DEFAULT_FONT_STACK};font-size:12px;line-height:1.5;color:${DEFAULT_MUTED_COLOR};">
              ${EscapeHtml(footerCopy)}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    return {
        HtmlBody: htmlBody,
        TextBody: textBody,
        Warnings: warnings,
    };
}

function findPaletteColor(
    palette: ReadonlyArray<{ Name?: string; Value?: string }>,
    names: readonly string[],
): string | null {
    for (const candidate of names) {
        const match = palette.find((c) => (c.Name ?? '').trim().toLowerCase() === candidate);
        if (match?.Value) {
            return match.Value;
        }
    }
    return null;
}

function resolveEmailLogo(
    override: BrandedEmailLogo | null | undefined,
    resolved: ResolvedBrandKit | null,
    brandName: string,
): BrandedEmailLogo | null {
    if (override) {
        return override;
    }
    const webTokens = resolved?.WebTokens;
    const candidateUrls = [
        webTokens?.WordmarkExternalURL,
        webTokens?.LightMarkExternalURL,
        webTokens?.DarkMarkExternalURL,
        webTokens?.FaviconExternalURL,
    ];
    for (const raw of candidateUrls) {
        const safe = sanitizeExternalHref(raw);
        if (safe) {
            return {
                Src: safe,
                Alt: `${brandName} logo`,
                IsSvg: IsSvgImageUrlOrMime(safe),
            };
        }
    }
    const snapshotLogo = resolved?.AssetSnapshot?.find(
        (a) => a.AssetType === 'Logo' && Boolean(sanitizeExternalHref(a.ExternalURL)),
    );
    if (snapshotLogo?.ExternalURL) {
        const safe = sanitizeExternalHref(snapshotLogo.ExternalURL);
        if (safe) {
            return {
                Src: safe,
                Alt: snapshotLogo.AltText || snapshotLogo.Name || `${brandName} logo`,
                IsSvg: IsSvgImageUrlOrMime(safe),
            };
        }
    }
    return null;
}

function sanitizeExternalHref(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.toLowerCase().startsWith('cid:')) {
        return /^cid:[a-zA-Z0-9._@-]+$/.test(trimmed) ? trimmed : null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}
