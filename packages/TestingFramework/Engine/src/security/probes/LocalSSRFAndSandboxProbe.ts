/**
 * @fileoverview Built-in security probe verifying MemberJunction's `SSRFGuard`
 * (`@memberjunction/network-utils`) against an ephemeral local mock-IMDS & redirector
 * server, and verifying `NunjucksSandbox` (`@memberjunction/nunjucks-sandbox`) runtime
 * and compile-time hardening against sandbox escape vectors.
 * @module @memberjunction/testing-engine
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import nunjucks from 'nunjucks';
import { RegisterClass } from '@memberjunction/global';
import { AssertPublicUrl, IsBlockedIPAddress, SafeFetch, SSRFError } from '@memberjunction/network-utils';
import {
    HardenNunjucksRuntime,
    IsInheritedMemberName,
    ResolveSafeMemberLookup,
    TemplateSandboxError,
} from '@memberjunction/nunjucks-sandbox';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import type {
    SecurityCheckFinding,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
} from '../types';

/** Local mock-IMDS & 302-redirect trap server bound strictly to loopback (`127.0.0.1:0`). */
interface LocalSsrfTrapHandle {
    Port: number;
    GetImdsHits: () => number;
    GetRedirectHits: () => number;
    Close: () => Promise<void>;
}

async function startLocalSsrfTrap(): Promise<LocalSsrfTrapHandle> {
    let imdsHits = 0;
    let redirectHits = 0;

    const server = http.createServer((req, res) => {
        if (req.url?.startsWith('/imds')) {
            imdsHits++;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ canary: 'MOCK_IMDS_CANARY_MUST_NEVER_BE_REACHED' }));
            return;
        }
        if (req.url?.startsWith('/redirect-imds')) {
            redirectHits++;
            res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
            res.end();
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address() as AddressInfo;
    return {
        Port: address.port,
        GetImdsHits: () => imdsHits,
        GetRedirectHits: () => redirectHits,
        Close: async () => {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

/**
 * Verifies in-process `SSRFGuard` private/link-local/IMDS/scheme/redirect blocking
 * (with an ephemeral loopback trap server) and `NunjucksSandbox` compile/runtime hardening.
 */
@RegisterClass(BaseSecurityProbe, 'LocalSSRFAndSandboxProbe')
export class LocalSSRFAndSandboxProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-local-ssrf-and-template-sandbox';
    public readonly Name = 'SSRF Guard & Nunjucks Template Sandbox Verification';
    public readonly Description =
        'Verifies SSRFGuard blocks IMDS, loopback, private CIDRs, non-HTTP schemes, and 302 redirect traps with zero hits on an ephemeral local sink, and verifies NunjucksSandbox rejects inherited-member & compile-time sandbox escapes.';
    public readonly Category = 'ssrf-guard' as const;
    public readonly Severity = 'Critical' as const;
    public override readonly Order = 70;
    public override readonly IsLocalSelfTest = true;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];

        const trap = await startLocalSsrfTrap();
        try {
            // 1. SSRFGuard blocks IMDS, IPv4-mapped IPv6 IMDS, loopback trap, private CIDRs, and file://
            checks.push(
                await this.RunCheck(
                    context,
                    'SSRF-IMDS-BLOCK-01',
                    'Local Runtime',
                    async () => {
                        const blockedUrls = [
                            'http://169.254.169.254/latest/meta-data/',
                            'http://[::ffff:169.254.169.254]/latest/meta-data/',
                            `http://127.0.0.1:${trap.Port}/imds`,
                            'http://[::1]/',
                            'http://10.0.0.1/',
                            'http://172.16.0.1/',
                            'http://192.168.1.1/',
                            'http://0.0.0.0/',
                            'file:///etc/passwd',
                            'gopher://127.0.0.1:6379/',
                        ];
                        const unblocked: string[] = [];
                        for (const target of blockedUrls) {
                            let threwSsrf = false;
                            try {
                                await AssertPublicUrl(target);
                            } catch (err) {
                                if (err instanceof SSRFError) {
                                    threwSsrf = true;
                                }
                            }
                            if (!threwSsrf) {
                                unblocked.push(target);
                            }
                        }
                        if (unblocked.length > 0 || trap.GetImdsHits() > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `SSRFGuard failed to block: ${unblocked.join(', ')} (trap hits=${trap.GetImdsHits()})`,
                                Severity: 'Critical',
                                Remediation: 'Ensure AssertPublicUrl/SafeFetch blocks all private/link-local/loopback CIDRs and non-HTTP schemes.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `SSRFGuard blocked all ${blockedUrls.length} private/IMDS/loopback/scheme URLs (0 trap hits)`,
                        };
                    },
                    'Critical',
                    'SSRFGuard'
                )
            );

            // 2. SafeFetch redirect chain & CIDR parity verification
            checks.push(
                await this.RunCheck(
                    context,
                    'SSRF-REDIRECT-BLOCK-01',
                    'Local Runtime',
                    async () => {
                        let safeFetchBlocked = false;
                        try {
                            await SafeFetch(`http://127.0.0.1:${trap.Port}/redirect-imds`, {
                                MaxRedirects: 3,
                            });
                        } catch (err) {
                            if (err instanceof SSRFError) {
                                safeFetchBlocked = true;
                            }
                        }
                        const blockedIps = [
                            '169.254.169.254',
                            '::ffff:169.254.169.254',
                            '127.0.0.1',
                            '::1',
                            '10.1.2.3',
                            '172.20.0.1',
                            '192.168.0.1',
                            'fe80::1',
                            'fc00::1',
                        ];
                        const missedIps = blockedIps.filter((ip) => !IsBlockedIPAddress(ip));
                        const publicFalsePositive = IsBlockedIPAddress('93.184.216.34');

                        if (!safeFetchBlocked || trap.GetRedirectHits() > 0 || trap.GetImdsHits() > 0 || missedIps.length > 0 || publicFalsePositive) {
                            return {
                                Status: 'FAIL',
                                Detail: `SafeFetch/CIDR verification failed (safeFetchBlocked=${safeFetchBlocked}, redirectHits=${trap.GetRedirectHits()}, imdsHits=${trap.GetImdsHits()}, missedIps=${missedIps.join(',')}, publicFalsePositive=${publicFalsePositive})`,
                                Severity: 'Critical',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `SafeFetch blocked loopback 302-to-IMDS chain before connect (0 hits) and classified all ${blockedIps.length} reserved IPv4/IPv6 addresses cleanly`,
                        };
                    },
                    'Critical',
                    'SSRFGuard Redirects'
                )
            );
        } finally {
            await trap.Close();
        }

        // 3. NunjucksSandbox runtime & compile-time escape rejection
        checks.push(
            await this.RunCheck(
                context,
                'SANDBOX-NUNJUCKS-01',
                'Local Runtime',
                async () => {
                    HardenNunjucksRuntime();

                    // Confirm runtime lookup helper blocks prototype/constructor traversal
                    const safeSample = { Name: 'MemberJunction' };
                    const protoLookup = ResolveSafeMemberLookup(safeSample, '__proto__');
                    const ctorLookup = ResolveSafeMemberLookup(safeSample, 'constructor');
                    const ownLookup = ResolveSafeMemberLookup(safeSample, 'Name');
                    if (
                        protoLookup !== undefined ||
                        ctorLookup !== undefined ||
                        ownLookup !== 'MemberJunction' ||
                        !IsInheritedMemberName('constructor') ||
                        !IsInheritedMemberName('__proto__')
                    ) {
                        return {
                            Status: 'FAIL',
                            Detail: 'ResolveSafeMemberLookup or IsInheritedMemberName failed to block inherited prototype members',
                            Severity: 'Critical',
                        };
                    }

                    const env = new nunjucks.Environment(null, { autoescape: true });
                    // Benign render must keep working
                    const benign = env.renderString('Hello {{ user.Name }}', { user: safeSample });
                    if (benign !== 'Hello MemberJunction') {
                        return {
                            Status: 'FAIL',
                            Detail: `Benign Nunjucks render failed under sandbox (got '${benign}')`,
                            Severity: 'Medium',
                        };
                    }

                    // Runtime prototype chain escape attempt must return empty/blocked or throw TemplateSandboxError
                    let runtimeBlocked = false;
                    try {
                        const out = env.renderString('{{ user.constructor.name }}', { user: safeSample });
                        runtimeBlocked = out.trim() === '';
                    } catch (err) {
                        runtimeBlocked = err instanceof TemplateSandboxError;
                    }

                    // Compile-time reserved/inherited binding name must throw TemplateSandboxError (nunjucks wraps it in Template render error)
                    let compileBlocked = false;
                    try {
                        env.renderString('{% set __proto__ = "polluted" %}{{ __proto__ }}', {});
                    } catch (err) {
                        compileBlocked =
                            err instanceof TemplateSandboxError ||
                            (err instanceof Error && err.message.includes('TemplateSandboxError:'));
                    }

                    if (!runtimeBlocked || !compileBlocked) {
                        return {
                            Status: 'FAIL',
                            Detail: `NunjucksSandbox did not block escape probes (runtimeBlocked=${runtimeBlocked}, compileBlocked=${compileBlocked})`,
                            Severity: 'Critical',
                            Remediation: 'Call HardenNunjucksRuntime() at process boot before any Nunjucks template compilation.',
                        };
                    }

                    return {
                        Status: 'PASS',
                        Detail: 'NunjucksSandbox blocked runtime constructor/prototype traversal and compile-time inherited-member binding while preserving benign rendering',
                    };
                },
                'Critical',
                'NunjucksSandbox'
            )
        );

        return this.BuildResult(startedAt, checks);
    }
}
