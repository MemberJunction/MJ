/**
 * @fileoverview Shared email-domain validation and public consumer-provider blocklist
 * for identity directory and organization sign-in policy workflows.
 *
 * Prevents an organization from claiming a shared consumer email domain (or any subdomain
 * of one, such as `gmail.com`, `mail.gmail.com`, or `sub.mailinator.com`) as its corporate
 * SSO/directory domain, and blocks smuggling characters (`@`, `/`, `\`, whitespace, control
 * characters, non-ASCII).
 */

/**
 * Consumer and disposable email domains that MUST NOT be attached as an organization's
 * corporate identity domain. Claiming one of these in a multi-tenant directory would route
 * unrelated public users into one tenant's sign-in policy.
 */
export const PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  // Google
  'gmail.com',
  'googlemail.com',
  // Microsoft
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'hotmail.fr',
  'live.com',
  'live.co.uk',
  'msn.com',
  // Yahoo / AOL
  'yahoo.com',
  'yahoo.co.uk',
  'yahoo.ca',
  'yahoo.fr',
  'yahoo.de',
  'ymail.com',
  'rocketmail.com',
  'aol.com',
  // Apple
  'icloud.com',
  'me.com',
  'mac.com',
  // Privacy / independent consumer providers
  'proton.me',
  'protonmail.com',
  'pm.me',
  'tutanota.com',
  'tuta.io',
  'fastmail.com',
  'hey.com',
  'zoho.com',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'yandex.com',
  'yandex.ru',
  'mail.ru',
  // Major ISP consumer mailboxes
  'comcast.net',
  'verizon.net',
  'att.net',
  'sbcglobal.net',
  'bellsouth.net',
  'cox.net',
  'charter.net',
  'earthlink.net',
  'optonline.net',
  'btinternet.com',
  'virginmedia.com',
  'sky.com',
  'rogers.com',
  'shaw.ca',
  'telus.net',
  'orange.fr',
  'free.fr',
  'web.de',
  't-online.de',
  // Disposable / throwaway mail providers
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  '10minutemail.com',
  'yopmail.com',
  'sharklasers.com',
]);

/** RFC 1035 maximum total length of a DNS domain name in ASCII octets. */
const MAX_DOMAIN_LENGTH = 253;

/** RFC 1035 maximum length of a single DNS label between dots. */
const MAX_LABEL_LENGTH = 63;

/** Result of validating and normalizing an organization email domain. */
export interface EmailDomainValidationResult {
  /** Whether the supplied input is a valid, non-public corporate email domain. */
  Valid: boolean;
  /** Lowercased, trimmed canonical domain name when {@link Valid} is `true`. */
  Normalized?: string;
  /** Human-readable explanation when {@link Valid} is `false`. */
  Error?: string;
}

/**
 * Checks whether a normalized domain or any of its parent domain suffixes matches
 * {@link PUBLIC_EMAIL_DOMAINS} (e.g. `gmail.com` AND `sub.mailinator.com`).
 */
function findBlockedPublicDomain(labels: readonly string[]): string | null {
  for (let i = 0; i <= labels.length - 2; i++) {
    const candidate = labels.slice(i).join('.');
    if (PUBLIC_EMAIL_DOMAINS.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Validates and normalizes an email domain intended for organization-level identity
 * directory ownership (SSO routing, domain verification, or sign-in policy enforcement).
 *
 * Strips a single optional leading `@`, trims surrounding whitespace, lowercases, verifies
 * RFC 1035 label syntax without polynomial regexes, and rejects domains (and subdomains) in
 * {@link PUBLIC_EMAIL_DOMAINS}.
 */
export function ValidateOrganizationEmailDomain(raw: string): EmailDomainValidationResult {
  const trimmed = (raw ?? '').trim().toLowerCase().replace(/^@/, '');
  if (!trimmed) {
    return { Valid: false, Error: 'Email domain is required.' };
  }

  if (trimmed.length > MAX_DOMAIN_LENGTH) {
    return { Valid: false, Error: 'Email domain is too long.' };
  }

  // Reject any control character, whitespace, path separator, '@' (email address), or non-ASCII.
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    const isLowerAlpha = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    const isDotOrHyphen = code === 46 || code === 45;
    if (!isLowerAlpha && !isDigit && !isDotOrHyphen) {
      return {
        Valid: false,
        Error: 'Enter a bare domain name (e.g. "acme.org") without "@", schemes, paths, or spaces.',
      };
    }
  }

  if (trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return { Valid: false, Error: 'Email domain must not start or end with a dot.' };
  }

  const labels = trimmed.split('.');
  if (labels.length < 2) {
    return { Valid: false, Error: 'Email domain must include a top-level domain (e.g. "acme.org").' };
  }

  for (const label of labels) {
    if (label.length === 0 || label.length > MAX_LABEL_LENGTH) {
      return { Valid: false, Error: 'Email domain contains an empty or overly long label.' };
    }
    if (label.startsWith('-') || label.endsWith('-')) {
      return { Valid: false, Error: 'Email domain labels must not start or end with a hyphen.' };
    }
  }

  const tld = labels[labels.length - 1] ?? '';
  const validAlphaTld = /^[a-z]{2,}$/.test(tld);
  const validPunycodeTld = /^xn--[a-z0-9]{2,}$/.test(tld);
  if (!validAlphaTld && !validPunycodeTld) {
    return { Valid: false, Error: 'Email domain must have a valid top-level domain.' };
  }

  const blocked = findBlockedPublicDomain(labels);
  if (blocked) {
    return {
      Valid: false,
      Error: `Public email provider "${blocked}" cannot be used as an organization sign-in domain.`,
    };
  }

  return { Valid: true, Normalized: trimmed };
}
