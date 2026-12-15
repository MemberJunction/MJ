import { describe, expect, it } from 'vitest';
import { BlueCypressProductSink } from '../../telemetry/BlueCypressProductSink';
import type { TelemetryHttpRequest } from '../../telemetry/BaseTelemetrySink';
import type { TelemetryPackage } from '../../telemetry/ShareLayerPackager';

const PKG: TelemetryPackage = {
    Payload: { ConsentTier: 'HealthAndAggregatedUsage', GeneratedAtIso: '2026-12-11T10:00:00.000Z' },
    PayloadJson: '{"ConsentTier":"HealthAndAggregatedUsage"}',
    PayloadHashHex: 'aa'.repeat(32),
};

function capture(statusCode = 202) {
    const requests: TelemetryHttpRequest[] = [];
    return { requests, transport: async (r: TelemetryHttpRequest) => { requests.push(r); return { StatusCode: statusCode }; } };
}

describe('BlueCypressProductSink', () => {
    it('posts the exact document with the signature headers', async () => {
        const { requests, transport } = capture();
        const sink = new BlueCypressProductSink({ EndpointUrl: 'https://telemetry.example.test/v1/package', Transport: transport });
        const ack = await sink.DeliverPackage(PKG, { InstallId: 'I1', SigningKeyHex: 'bb'.repeat(32), SignatureHeader: 'sha256=xyz' });
        expect(ack).toMatchObject({ Success: true, StatusCode: 202 });
        expect(requests[0].Body).toBe(PKG.PayloadJson);
        expect(requests[0].Headers).toMatchObject({
            'x-mj-install-id': 'I1', 'x-mj-consent-tier': 'HealthAndAggregatedUsage',
            'x-mj-payload-sha256': PKG.PayloadHashHex, 'x-mj-signature': 'sha256=xyz',
        });
        expect(requests[0].Headers['x-mj-key-registration']).toBeUndefined();
    });

    it('sends the key registration header only when the context has one', async () => {
        const { requests, transport } = capture();
        const sink = new BlueCypressProductSink({ EndpointUrl: 'https://telemetry.example.test/v1/package', Transport: transport });
        await sink.DeliverPackage(PKG, { InstallId: 'I1', SigningKeyHex: 'bb'.repeat(32), SignatureHeader: 'sha256=xyz', KeyRegistrationHex: 'bb'.repeat(32) });
        expect(requests[0].Headers['x-mj-key-registration']).toBe('bb'.repeat(32));
    });

    it('reports a failed delivery without throwing', async () => {
        const { transport } = capture(503);
        const sink = new BlueCypressProductSink({ EndpointUrl: 'https://telemetry.example.test/v1/package', Transport: transport });
        expect(await sink.DeliverPackage(PKG, { InstallId: 'I1', SigningKeyHex: 'bb'.repeat(32) })).toMatchObject({ Success: false, StatusCode: 503 });
    });

    it('needs an address', () => {
        expect(() => new BlueCypressProductSink({ EndpointUrl: '' })).toThrow(/EndpointUrl/);
    });

    it('refuses an address that is not https, but allows http to a loopback host', () => {
        for (const url of ['http://telemetry.example.test/v1/package', 'ftp://telemetry.example.test/v1/package', 'not a url']) {
            expect(() => new BlueCypressProductSink({ EndpointUrl: url })).toThrow(/https/);
        }
        for (const url of ['http://localhost:8080/v1/package', 'http://127.0.0.1/v1/package', 'http://[::1]:9000/v1/package']) {
            expect(() => new BlueCypressProductSink({ EndpointUrl: url })).not.toThrow();
        }
    });
});
