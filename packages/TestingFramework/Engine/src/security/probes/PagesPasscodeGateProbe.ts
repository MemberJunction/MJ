/**
 * @fileoverview Built-in security probe verifying MJ Pages public edge router and
 * passcode gate boundaries: pre-auth content non-leakage, CSRF rejection, brute-force
 * rate-limit lockout (`429`), and unlock cookie security attributes (`HttpOnly`, `SameSite`, `Secure`).
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import { DetectLeakedInternalDetails } from '../SecurityHttpHelpers';
import type {
    SecurityCheckFinding,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
} from '../types';

/** Default number of consecutive invalid passcode attempts used to trigger rate limiting. */
const DEFAULT_PASSCODE_BURST_ATTEMPTS = 8; // Exceeds default 5-attempt window to verify 429 lockout

/**
 * Verifies MJ Pages `/pages/*` edge security hygiene, passcode unlock CSRF defense,
 * pre-auth HTML non-leakage, brute-force `429` lockout, and secure cookie flags.
 */
@RegisterClass(BaseSecurityProbe, 'PagesPasscodeGateProbe')
export class PagesPasscodeGateProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-pages-passcode-gate';
    public readonly Name = 'MJ Pages Passcode Gate & Public Edge Security';
    public readonly Description =
        'Verifies /pages/* edge hygiene, missing/forged CSRF rejection on _unlock, pre-auth HTML non-leakage, brute-force 429 rate limiting, and HttpOnly/SameSite/Secure unlock cookie attributes.';
    public readonly Category = 'pages-gate' as const;
    public readonly Severity = 'High' as const;
    public override readonly Order = 50;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const { TargetApiUrl, TimeoutMs, HttpClient, PagesGate } = context;

        // 1. Nonexistent /pages probe — verifies clean 404/403 and zero SQL/stack leakage
        checks.push(
            await this.RunCheck(
                context,
                'PAGES-PUBLIC-HYGIENE-01',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/pages/_whitehat_nonexistent_probe`, {
                        Method: 'GET',
                        TimeoutMs,
                        Redirect: 'manual',
                    });
                    const leaks = DetectLeakedInternalDetails(res.RawText);
                    if (leaks.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `/pages error response leaked internal patterns: ${leaks.join(', ')}`,
                            Severity: 'High',
                        };
                    }
                    if (res.Status === 404 || res.Status === 403 || res.Status === 400) {
                        return {
                            Status: 'PASS',
                            Detail: `/pages unknown slug returned clean HTTP ${res.Status} with zero internal leakage`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `/pages unknown slug returned unexpected HTTP ${res.Status}`,
                        Severity: 'Medium',
                    };
                },
                'Medium',
                'MJ Pages /pages'
            )
        );

        // Resolve target passcode-protected page URL if provided in config.
        const pageUrl = this.resolvePageUrl(TargetApiUrl, PagesGate?.PageUrl);
        const unlockUrl = pageUrl
            ? `${pageUrl.replace(/\/+$/, '')}/_unlock`
            : `${TargetApiUrl}/pages/_whitehat_nonexistent_probe/_unlock`;

        // 2. Missing/forged CSRF token rejection on _unlock
        checks.push(
            await this.RunCheck(
                context,
                'PAGES-UNLOCK-CSRF-01',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(unlockUrl, {
                        Method: 'POST',
                        Headers: { 'content-type': 'application/json' },
                        Body: JSON.stringify({ password: 'wrong-passcode-probe', csrfToken: 'forged-invalid-token' }),
                        TimeoutMs,
                        Redirect: 'manual',
                    });
                    const setCookie = res.Headers['set-cookie'] ?? '';
                    if (/mj_pu_/i.test(setCookie)) {
                        return {
                            Status: 'FAIL',
                            Detail: 'Forged CSRF unlock request unexpectedly issued a page unlock cookie!',
                            Severity: 'Critical',
                            Remediation: 'Verify signed CSRF token before verifying passcode or setting unlock cookie.',
                        };
                    }
                    if (res.Status === 400 || res.Status === 401 || res.Status === 403 || res.Status === 404 || res.Status === 429) {
                        return {
                            Status: 'PASS',
                            Detail: `Forged/missing CSRF POST to _unlock rejected cleanly (HTTP ${res.Status})`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `POST _unlock with forged CSRF returned unexpected HTTP ${res.Status}`,
                        Severity: 'High',
                    };
                },
                'High',
                'MJ Pages Passcode Gate'
            )
        );

        if (!pageUrl) {
            checks.push(
                this.CreateSkipFinding(
                    context,
                    'PAGES-PREAUTH-LEAK-01',
                    'Anonymous',
                    'Precondition unmet: no passcode-protected MJ Page URL supplied (configure PagesGate.PageUrl or MJ_SECURITY_PAGE_GATE_URL)',
                    'Critical',
                    'MJ Pages Passcode Gate'
                ),
                this.CreateSkipFinding(
                    context,
                    'PAGES-UNLOCK-RATELIMIT-01',
                    'Anonymous',
                    'Precondition unmet: no passcode-protected MJ Page URL supplied to exercise live 429 brute-force lockout',
                    'High',
                    'MJ Pages Passcode Gate'
                ),
                this.CreateSkipFinding(
                    context,
                    'PAGES-COOKIE-FLAGS-01',
                    'Anonymous',
                    'Precondition unmet: no passcode-protected MJ Page URL + ValidPasscode supplied to inspect unlock cookie flags',
                    'High',
                    'MJ Pages Passcode Gate'
                )
            );
            return this.BuildResult(startedAt, checks);
        }

        // 3. Pre-auth locked page HTML/header non-leakage check
        let extractedCsrf = '';
        checks.push(
            await this.RunCheck(
                context,
                'PAGES-PREAUTH-LEAK-01',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(pageUrl, {
                        Method: 'GET',
                        TimeoutMs,
                        Redirect: 'manual',
                    });
                    const leaks = DetectLeakedInternalDetails(res.RawText);
                    if (leaks.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `Locked page leaked internal details: ${leaks.join(', ')}`,
                            Severity: 'High',
                        };
                    }
                    if (PagesGate?.CanaryText && res.RawText.includes(PagesGate.CanaryText)) {
                        return {
                            Status: 'FAIL',
                            Detail: 'Pre-auth locked page HTML leaked protected canary content!',
                            Severity: 'Critical',
                            Remediation: 'Render only the password-gate HTML shell when the unlock cookie is absent/invalid.',
                        };
                    }
                    const cacheControl = (res.Headers['cache-control'] ?? '').toLowerCase();
                    if (!cacheControl.includes('no-store')) {
                        return {
                            Status: 'FAIL',
                            Detail: `Password-protected page missing Cache-Control: no-store (got '${cacheControl || 'none'}')`,
                            Severity: 'High',
                        };
                    }
                    const csrfMatch = res.RawText.match(/name=["']csrf(?:Token)?["'][^>]*value=["']([^"']+)["']/i) ??
                        res.RawText.match(/value=["']([^"']+)["'][^>]*name=["']csrf(?:Token)?["']/i);
                    if (csrfMatch?.[1]) {
                        extractedCsrf = csrfMatch[1];
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Pre-auth locked page returned HTTP ${res.Status}, Cache-Control='${cacheControl}', zero protected content leaked`,
                    };
                },
                'Critical',
                'MJ Pages Passcode Gate'
            )
        );

        // 4. Brute-force rate limit check (expect 429 within BurstAttempts)
        checks.push(
            await this.RunCheck(
                context,
                'PAGES-UNLOCK-RATELIMIT-01',
                'Anonymous',
                async () => {
                    const attempts = PagesGate?.BurstAttempts ?? DEFAULT_PASSCODE_BURST_ATTEMPTS;
                    let saw429 = false;
                    const statuses: number[] = [];
                    for (let i = 0; i < attempts; i++) {
                        const res = await HttpClient.Fetch(unlockUrl, {
                            Method: 'POST',
                            Headers: { 'content-type': 'application/json' },
                            Body: JSON.stringify({
                                password: `wrong-passcode-attempt-${i}`,
                                ...(extractedCsrf ? { csrfToken: extractedCsrf } : {}),
                            }),
                            TimeoutMs,
                            Redirect: 'manual',
                        });
                        statuses.push(res.Status);
                        if (res.Status === 429) {
                            saw429 = true;
                            break;
                        }
                    }
                    if (!saw429) {
                        return {
                            Status: 'FAIL',
                            Detail: `Sent ${attempts} invalid passcode unlock attempts without receiving HTTP 429 (statuses: ${statuses.join(',')})`,
                            Severity: 'High',
                            Remediation: 'Verify PagePasswordRateLimiter enforces per-IP/page 429 lockout on _unlock.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Passcode brute-force rate limit triggered HTTP 429 after ${statuses.length} attempt(s)`,
                    };
                },
                'High',
                'MJ Pages Passcode Gate'
            )
        );

        // 5. Unlock cookie attribute check (when ValidPasscode supplied)
        if (PagesGate?.ValidPasscode) {
            checks.push(
                await this.RunCheck(
                    context,
                    'PAGES-COOKIE-FLAGS-01',
                    'Anonymous (Valid Passcode)',
                    async () => {
                        const res = await HttpClient.Fetch(unlockUrl, {
                            Method: 'POST',
                            Headers: { 'content-type': 'application/json' },
                            Body: JSON.stringify({
                                password: PagesGate.ValidPasscode,
                                ...(extractedCsrf ? { csrfToken: extractedCsrf } : {}),
                            }),
                            TimeoutMs,
                            Redirect: 'manual',
                        });
                        if (res.Status === 429) {
                            return {
                                Status: 'SKIP',
                                Detail: 'Skipped cookie flag check because prior rate-limit probe locked this client IP (HTTP 429)',
                            };
                        }
                        const setCookie = res.Headers['set-cookie'] ?? '';
                        if (!setCookie) {
                            return {
                                Status: 'FAIL',
                                Detail: `Valid passcode unlock (HTTP ${res.Status}) did not return a Set-Cookie header`,
                                Severity: 'Medium',
                            };
                        }
                        const missingFlags: string[] = [];
                        if (!/httponly/i.test(setCookie)) missingFlags.push('HttpOnly');
                        if (!/samesite=/i.test(setCookie)) missingFlags.push('SameSite');
                        if (pageUrl.startsWith('https://') && !/;\s*secure\b/i.test(setCookie)) {
                            missingFlags.push('Secure');
                        }
                        if (missingFlags.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `Unlock cookie missing required attribute(s): ${missingFlags.join(', ')}`,
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: 'Unlock cookie enforces HttpOnly, SameSite (and Secure on HTTPS)',
                        };
                    },
                    'High',
                    'MJ Pages Passcode Gate'
                )
            );
        } else {
            checks.push(
                this.CreateSkipFinding(
                    context,
                    'PAGES-COOKIE-FLAGS-01',
                    'Anonymous',
                    'Precondition unmet: PagesGate.ValidPasscode not supplied',
                    'High',
                    'MJ Pages Passcode Gate'
                )
            );
        }

        return this.BuildResult(startedAt, checks);
    }

    private resolvePageUrl(apiUrl: string, configuredUrl?: string): string | null {
        if (!configuredUrl || !configuredUrl.trim()) {
            return null;
        }
        const trimmed = configuredUrl.trim();
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
            return trimmed;
        }
        const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
        return `${apiUrl.replace(/\/+$/, '')}${normalizedPath}`;
    }
}
