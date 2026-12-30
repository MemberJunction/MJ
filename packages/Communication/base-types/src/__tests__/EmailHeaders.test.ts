import { describe, expect, it } from 'vitest';
import {
    BuildAgentOutboundEmailHeaders,
    CompactParsedHeaders,
    EvaluateInboundLoopSuppression,
    ExtractEmailThreadingHeaders,
    ParseRfc5322Headers,
    ScrubUrlCredentials,
} from '../EmailHeaders';

describe('EmailHeaders', () => {
    describe('ParseRfc5322Headers', () => {
        it('parses folded continuation lines, repeated headers, and lowercases keys', () => {
            const raw = [
                'Received: from mx1.example.com',
                ' by mx2.example.com with ESMTPS',
                '\tfor <agent@agents.example.org>',
                'Received: from client.example.com by mx1.example.com',
                'Message-ID: <msg-123@sender.example.com>',
                'In-Reply-To: <parent-456@sender.example.com>',
                'References: <root-1@sender.example.com>',
                ' <parent-456@sender.example.com>',
                'Authentication-Results: mx.sendgrid.net; dkim=pass header.d=sender.example.com;',
                '  dmarc=pass header.from=sender.example.com',
                '',
                'Body-Line-Should-Be-Ignored: true',
            ].join('\r\n');

            const parsed = ParseRfc5322Headers(raw);
            expect(parsed['received']).toEqual([
                'from mx1.example.com by mx2.example.com with ESMTPS for <agent@agents.example.org>',
                'from client.example.com by mx1.example.com',
            ]);
            expect(parsed['message-id']).toEqual(['<msg-123@sender.example.com>']);
            expect(parsed['in-reply-to']).toEqual(['<parent-456@sender.example.com>']);
            expect(parsed['references']).toEqual([
                '<root-1@sender.example.com> <parent-456@sender.example.com>',
            ]);
            expect(parsed['authentication-results']).toEqual([
                'mx.sendgrid.net; dkim=pass header.d=sender.example.com; dmarc=pass header.from=sender.example.com',
            ]);
            expect(parsed['body-line-should-be-ignored']).toBeUndefined();

            const compact = CompactParsedHeaders(parsed);
            expect(Array.isArray(compact['received'])).toBe(true);
            expect(compact['message-id']).toBe('<msg-123@sender.example.com>');
        });

        it('ignores prototype-pollution header names', () => {
            const parsed = ParseRfc5322Headers('__proto__: bad\r\nconstructor: bad\r\nSubject: Safe');
            expect(Object.keys(parsed)).toEqual(['subject']);
        });
    });

    describe('ExtractEmailThreadingHeaders', () => {
        it('extracts canonical Message-ID, In-Reply-To, and deduplicated References', () => {
            const threading = ExtractEmailThreadingHeaders({
                'message-id': '  <reply-2@example.com>  ',
                'in-reply-to': '<reply-1@example.com>',
                references: [
                    '<root@example.com> <reply-1@example.com>',
                    '<reply-1@example.com> <extra@example.com>',
                ],
            });
            expect(threading).toEqual({
                InternetMessageID: '<reply-2@example.com>',
                InReplyTo: '<reply-1@example.com>',
                References: ['<root@example.com>', '<reply-1@example.com>', '<extra@example.com>'],
            });
        });
    });

    describe('EvaluateInboundLoopSuppression', () => {
        it('allows ordinary human email with Auto-Submitted: no', () => {
            const res = EvaluateInboundLoopSuppression({
                Headers: {
                    'auto-submitted': 'no',
                    'return-path': '<alex@icf-demo.org>',
                },
                FromAddress: 'Alex <alex@icf-demo.org>',
                RecipientAddresses: ['assistant@agents.icf-demo.org'],
                EnvelopeFrom: 'alex@icf-demo.org',
            });
            expect(res.Suppressed).toBe(false);
            expect(res.Reason).toBeNull();
        });

        it('suppresses bounces, RFC 3834 Auto-Submitted, Precedence, List headers, automated senders, and self-send loops', () => {
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'return-path': '<>' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ EnvelopeFrom: '' }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'auto-submitted': 'auto-replied' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'auto-submitted': 'auto-generated' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { precedence: 'bulk' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'list-unsubscribe': '<mailto:unsub@example.org>' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'list-id': 'updates.icf-demo.org' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'x-autoreply': 'yes' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ Headers: { 'x-auto-response-suppress': 'All' } }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ FromAddress: 'No-Reply <no-reply@icf-demo.org>' }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({ FromAddress: 'MAILER-DAEMON@icf-demo.org' }).Suppressed
            ).toBe(true);
            expect(
                EvaluateInboundLoopSuppression({
                    FromAddress: 'Assistant <assistant@agents.icf-demo.org>',
                    RecipientAddresses: ['assistant@agents.icf-demo.org'],
                }).Suppressed
            ).toBe(true);
        });
    });

    describe('BuildAgentOutboundEmailHeaders', () => {
        it('stamps RFC 3834 loop suppression, threading, and X-MJ-Agent-Origin headers', () => {
            const headers = BuildAgentOutboundEmailHeaders({
                MessageID: 'out-1@agents.icf-demo.org',
                InReplyTo: '<in-1@icf-demo.org>',
                References: ['<root@icf-demo.org>', 'in-1@icf-demo.org'],
                AutoSubmitted: 'auto-generated',
                AgentOriginHeader: 'agent-1:thread-hash:sig123',
            });
            expect(headers).toEqual({
                'Auto-Submitted': 'auto-generated',
                'X-Auto-Response-Suppress': 'All',
                'Message-ID': '<out-1@agents.icf-demo.org>',
                'In-Reply-To': '<in-1@icf-demo.org>',
                References: '<root@icf-demo.org> <in-1@icf-demo.org>',
                'X-MJ-Agent-Origin': 'agent-1:thread-hash:sig123',
            });
        });
    });

    describe('ScrubUrlCredentials', () => {
        it('removes embedded Basic Auth credentials from standalone URLs and error messages', () => {
            expect(
                ScrubUrlCredentials('https://mj:top-secret-999@api.icf-demo.org/comms/inbound/sendgrid/123')
            ).toBe('https://api.icf-demo.org/comms/inbound/sendgrid/123');
            expect(
                ScrubUrlCredentials(
                    'Webhook POST to https://mj:secret-token@api.icf-demo.org/hook failed with 500'
                )
            ).toBe('Webhook POST to https://api.icf-demo.org/hook failed with 500');
            expect(
                ScrubUrlCredentials('https://api.icf-demo.org/comms/inbound/sendgrid/123')
            ).toBe('https://api.icf-demo.org/comms/inbound/sendgrid/123');
        });
    });
});
