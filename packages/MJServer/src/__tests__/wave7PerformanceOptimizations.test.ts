import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('type-graphql', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const noop = () => () => {};
  return {
    ...actual,
    Resolver: noop,
    Query: noop,
    Mutation: noop,
    Field: noop,
    ObjectType: noop,
    InputType: noop,
    Arg: noop,
    Ctx: noop,
    FieldResolver: noop,
    Root: noop,
    PubSub: noop,
    Subscription: noop,
    Directive: noop,
  };
});

vi.mock('../index.js', () => ({
  GetDbType: () => 'sqlserver',
}));

vi.mock('../auth/index.js', () => ({
  GetSystemUser: () => null,
}));

vi.mock('../config.js', () => ({
  configInfo: {
    publicUrl: 'http://localhost:4000',
    graphqlRootPath: '/',
    basePath: '',
  },
}));

import http from 'node:http';
import zlib from 'node:zlib';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { GraphQLObjectType } from 'graphql';
import { SerializeRowsColumnar, COLUMNAR_OMITTED_SENTINEL } from '../generic/columnarWireFormat.js';
import {
  CreateCompressionAndEtagMiddleware,
  PrecompressedResponseCache,
  NegotiateContentEncoding,
  ComputeWeakETag,
  DoesIfNoneMatchMatch,
} from '../http/compressionAndEtagMiddleware.js';
import {
  DEFAULT_BROADCAST_EXCLUDED_ENTITIES,
  RegisterBroadcastExcludedEntities,
  GetRegisteredBroadcastExcludedEntities,
  IsRegisteredBroadcastExcludedEntity,
  ClearRegisteredBroadcastExcludedEntities,
} from '../broadcast/broadcastExclusionRegistry.js';
import { SequencedRoleBucketBroadcastProvider } from '../broadcast/providers/SequencedRoleBucketBroadcastProvider.js';
import {
  RunWithServerTiming,
  RecordServerTiming,
  MeasureServerTiming,
  FormatCurrentServerTimingHeader,
} from '../observability/serverTiming.js';
import { ApplyBuiltInDirectivesTransformer } from '../directives/index.js';
import {
  RegisterAccessToken,
  GetAccessTokenCount,
  PruneExpiredTokens,
  GetDataAccessToken,
} from '../resolvers/GetDataResolver.js';

describe('Wave 7 Server Performance Optimizations', () => {
  describe('2A. Columnar RunViews Wire Format', () => {
    it('serializes rows into compact columnar tuples, preserves FLS key omission, and cuts wire bytes >= 40%', () => {
      const rows = Array.from({ length: 40 }, (_, idx) => {
        const row: Record<string, unknown> = {
          ID: `00000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
          ConversationID: '11111111-1111-4111-8111-111111111111',
          Role: idx % 2 === 0 ? 'User' : 'AI',
          Message: `Message number ${idx}`,
          Sequence: idx,
          IsComplete: true,
          DeletedAt: null,
          __mj_CreatedAt: '2026-12-09T10:00:00.000Z',
        };
        // Simulate FLS stripping ConfidentialNotes on odd rows (key omitted vs null)
        if (idx % 2 === 0) {
          row['ConfidentialNotes'] = `note-${idx}`;
        }
        return row;
      });

      const columnar = SerializeRowsColumnar(rows, 'e1', {
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [],
      } as never);
      expect(columnar.EntityID).toBe('e1');
      expect(columnar.Columns).toContain('ID');
      expect(columnar.Columns).toContain('ConfidentialNotes');
      expect(columnar.PrimaryKeyColumnIndices).toEqual([columnar.Columns.indexOf('ID')]);

      const tuples = JSON.parse(columnar.RowsJSON) as unknown[][];
      expect(tuples).toHaveLength(40);
      const notesColIdx = columnar.Columns.indexOf('ConfidentialNotes');
      const deletedColIdx = columnar.Columns.indexOf('DeletedAt');
      expect(tuples[0][notesColIdx]).toBe('note-0');
      expect(tuples[1][notesColIdx]).toBe(COLUMNAR_OMITTED_SENTINEL);
      expect(tuples[1][deletedColIdx]).toBeNull();

      const legacyBytes = Buffer.byteLength(
        JSON.stringify(rows.map((r) => ({ PrimaryKey: [{ FieldName: 'ID', Value: r.ID }], EntityID: 'e1', Data: JSON.stringify(r) }))),
        'utf8',
      );
      const columnarBytes = Buffer.byteLength(JSON.stringify(columnar), 'utf8');
      const savingsRatio = 1 - columnarBytes / legacyBytes;
      expect(savingsRatio).toBeGreaterThanOrEqual(0.4);
    });
  });

  it('reads each present cell once and preserves sparse fields and explicit falsy values', () => {
    let reads = 0;
    const result = SerializeRowsColumnar([
      { get Label() { reads++; return ''; }, Amount: 0, Enabled: false, DeletedAt: null },
      { Amount: undefined, Enabled: true },
    ], null, undefined);
    expect(reads).toBe(1);
    expect(result.Columns).toEqual(['Label', 'Amount', 'Enabled', 'DeletedAt']);
    expect(JSON.parse(result.RowsJSON)).toEqual([
      ['', 0, false, null],
      [COLUMNAR_OMITTED_SENTINEL, COLUMNAR_OMITTED_SENTINEL, true, COLUMNAR_OMITTED_SENTINEL],
    ]);
  });

  describe('2B. Brotli Compression + Weak ETag / 304 + Precompressed Buffer Cache', () => {
    it('negotiates Brotli over gzip, computes matching weak ETags, and caches precompressed buffers', () => {
      expect(NegotiateContentEncoding('gzip, deflate, br')).toBe('br');
      expect(NegotiateContentEncoding('gzip, deflate')).toBe('gzip');
      expect(NegotiateContentEncoding('identity')).toBe('identity');

      const buf = Buffer.from('{"hello":"world"}', 'utf8');
      const etag = ComputeWeakETag(buf);
      expect(etag.startsWith('W/"')).toBe(true);
      expect(DoesIfNoneMatchMatch(etag, etag)).toBe(true);
      expect(DoesIfNoneMatchMatch('*', etag)).toBe(true);
      expect(DoesIfNoneMatchMatch('W/"different"', etag)).toBe(false);

      const cache = new PrecompressedResponseCache();
      const payload = Buffer.from('{"items":[' + '"row",'.repeat(300) + '"end"]}', 'utf8');
      const compressed = zlib.brotliCompressSync(payload);
      cache.Set(`${etag}:br`, compressed);
      expect(cache.Get(`${etag}:br`)).toBe(compressed);
      expect(cache.Size).toBe(1);
      expect(cache.TotalBytes).toBe(compressed.byteLength);
      expect(zlib.brotliDecompressSync(cache.Get(`${etag}:br`)!).toString('utf8')).toBe(payload.toString('utf8'));
      expect(compressed.byteLength).toBeLessThan(payload.byteLength);
    });

    it('serves Brotli and 304 for JSON while preserving SSE, partial and encoded responses', async () => {
      const cache = new PrecompressedResponseCache();
      const middleware = CreateCompressionAndEtagMiddleware(cache);
      const bigBody = JSON.stringify({ data: { items: Array.from({ length: 80 }, (_, i) => ({ id: i, label: `item-${i}-payload` })) } });
      const callbacks: string[] = [];
      const preEncoded = zlib.gzipSync(bigBody);

      const server = http.createServer((req, res) => {
        middleware(req as never, res as never, () => {
          if (req.url === '/partial' || req.url === '/range-header') {
            res.setHeader('Content-Type', 'text/plain');
            // A late status/header must drain earlier writes exactly once, in order.
            res.write(bigBody.slice(0, 10), () => callbacks.push('first'));
            if (req.url === '/partial') res.statusCode = 206;
            else res.setHeader('Content-Range', `bytes 0-${bigBody.length - 1}/*`);
            res.write(bigBody.slice(10, 20), () => callbacks.push('second'));
            res.end(bigBody.slice(20), () => callbacks.push('end'));
            return;
          }
          if (req.url === '/encoded') {
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Content-Encoding', 'gzip');
            res.end(preEncoded);
            return;
          }
          if (req.url === '/sse') {
            res.setHeader('Content-Type', 'text/event-stream');
            res.statusCode = 200;
            res.end('data: {"ok":true}\n\n');
            return;
          }
          res.setHeader('Content-Type', 'application/json');
          res.statusCode = 200;
          res.end(bigBody);
        });
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected AddressInfo');
      const port = addr.port;

      const request = (path: string, headers: Record<string, string>) =>
        new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
          });
          req.on('error', reject);
          req.end();
        });

      try {
        const brResp = await request('/graphql', { 'Accept-Encoding': 'br, gzip' });
        expect(brResp.status).toBe(200);
        expect(brResp.headers['content-encoding']).toBe('br');
        expect(typeof brResp.headers['etag']).toBe('string');
        expect(zlib.brotliDecompressSync(brResp.body).toString('utf8')).toBe(bigBody);

        const notModified = await request('/graphql', {
          'Accept-Encoding': 'br',
          'If-None-Match': String(brResp.headers['etag']),
        });
        expect(notModified.status).toBe(304);
        expect(notModified.body.byteLength).toBe(0);

        const gzipResp = await request('/graphql', { 'Accept-Encoding': 'gzip' });
        expect(gzipResp.status).toBe(200);
        expect(gzipResp.headers['content-encoding']).toBe('gzip');
        expect(zlib.gunzipSync(gzipResp.body).toString('utf8')).toBe(bigBody);

        const sseResp = await request('/sse', { 'Accept-Encoding': 'br, gzip' });
        expect(sseResp.status).toBe(200);
        expect(sseResp.headers['content-encoding']).toBeUndefined();
        expect(sseResp.body.toString('utf8')).toContain('data: {"ok":true}');

        for (const path of ['/partial', '/range-header']) {
          callbacks.length = 0;
          const partial = await request(path, { 'Accept-Encoding': 'br, gzip' });
          expect(partial.status).toBe(path === '/partial' ? 206 : 200);
          expect(partial.headers['content-encoding']).toBeUndefined();
          expect(partial.body.toString()).toBe(bigBody);
          expect(callbacks).toEqual(['first', 'second', 'end']);
        }
        const encoded = await request('/encoded', { 'Accept-Encoding': 'br, gzip' });
        expect(encoded.headers['content-encoding']).toBe('gzip');
        expect(encoded.body.equals(preEncoded)).toBe(true);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe('5. Broadcast Exclusion Defaults & Downstream Extensibility', () => {
    beforeEach(() => {
      ClearRegisteredBroadcastExcludedEntities();
    });

    afterEach(() => {
      ClearRegisteredBroadcastExcludedEntities();
    });

    it('excludes default telemetry entities, unions additionalExcludedEntities, and honors programmatic RegisterBroadcastExcludedEntities', () => {
      expect(DEFAULT_BROADCAST_EXCLUDED_ENTITIES).toContain('MJ: Audit Logs');
      expect(DEFAULT_BROADCAST_EXCLUDED_ENTITIES).toContain('MJ: AI Agent Run Steps');
      expect(DEFAULT_BROADCAST_EXCLUDED_ENTITIES).toContain('MJ: AI Prompt Runs');

      const provider = new SequencedRoleBucketBroadcastProvider();
      provider.Configure({
        excludedEntities: [...DEFAULT_BROADCAST_EXCLUDED_ENTITIES],
        additionalExcludedEntities: ['Custom: Telemetry Events'],
      });

      expect(provider.ShouldBroadcastEntity('MJ: Audit Logs')).toBe(false);
      expect(provider.ShouldBroadcastEntity('mj: ai prompt runs')).toBe(false);
      expect(provider.ShouldBroadcastEntity('Custom: Telemetry Events')).toBe(false);
      expect(provider.ShouldBroadcastEntity('MJ: Conversations')).toBe(true);

      RegisterBroadcastExcludedEntities(['BizApp: Sync Heartbeats']);
      expect(GetRegisteredBroadcastExcludedEntities()).toContain('bizapp: sync heartbeats');
      expect(IsRegisteredBroadcastExcludedEntity('BizApp: Sync Heartbeats')).toBe(true);
      expect(provider.ShouldBroadcastEntity('BizApp: Sync Heartbeats')).toBe(false);
    });
  });

  describe('6. Server-Timing Header & Precomputed Token Digest Lookup', () => {
    it('accumulates auth/rls/sql/serialize/total timings in AsyncLocalStorage', async () => {
      expect(FormatCurrentServerTimingHeader()).toBeNull();
      const header = await RunWithServerTiming(async () => {
        RecordServerTiming('auth', 1.25);
        RecordServerTiming('rls', 0.5);
        await MeasureServerTiming('sql', async () => {
          await new Promise((r) => setTimeout(r, 2));
        });
        RecordServerTiming('serialize', 0.75, 'columnar');
        return FormatCurrentServerTimingHeader();
      });
      expect(header).toContain('auth;dur=1.25');
      expect(header).toContain('rls;dur=0.5');
      expect(header).toContain('sql;dur=');
      expect(header).toContain('serialize;dur=0.75;desc="columnar"');
      expect(header).toContain('total;dur=');
    });

    it('registers and prunes precomputed SHA-256 access token digests cleanly', () => {
      const beforeCount = GetAccessTokenCount();
      const active = RegisterAccessToken('wave7-active-token-' + Date.now(), 60_000, { entityName: 'MJ: Users' });
      expect(active).toBeInstanceOf(GetDataAccessToken);
      expect(GetAccessTokenCount()).toBe(beforeCount + 1);

      const expired = RegisterAccessToken('wave7-expired-token-' + Date.now(), -1_000, { entityName: 'MJ: Users' });
      expect(expired.Token).toContain('wave7-expired-token-');
      PruneExpiredTokens(new Date(Date.now() + 500));
      expect(GetAccessTokenCount()).toBe(beforeCount + 1);

      // Clean up the active token
      PruneExpiredTokens(new Date(Date.now() + 120_000));
      expect(GetAccessTokenCount()).toBe(beforeCount);
    });
  });

  describe('9. Root-Only ApplyBuiltInDirectivesTransformer', () => {
    it('wraps root Query fields while leaving plain non-root @ObjectType fields unwrapped', async () => {
      const baseSchema = makeExecutableSchema({
        typeDefs: `
          type SyntheticEntity_ {
            ID: String
            Name: String
            Description: String
          }
          type Query {
            ping: SyntheticEntity_
          }
        `,
        resolvers: {
          Query: {
            ping: () => ({ ID: '1', Name: 'Alpha', Description: 'Test' }),
          },
        },
      });

      const schema = ApplyBuiltInDirectivesTransformer(baseSchema);
      const transformedQuery = schema.getQueryType()!.getFields();
      const transformedItem = (schema.getType('SyntheticEntity_') as GraphQLObjectType).getFields();

      // Root field MUST be wrapped with auth directive enforcement
      expect(typeof transformedQuery.ping.resolve).toBe('function');
      // Plain non-root object fields MUST remain unwrapped (zero per-column closure overhead)
      expect(transformedItem.ID.resolve).toBeUndefined();
      expect(transformedItem.Name.resolve).toBeUndefined();
      expect(transformedItem.Description.resolve).toBeUndefined();

      // Inactive / unauthenticated caller is rejected at root resolver
      expect(() => transformedQuery.ping.resolve!(undefined, {}, {}, {} as never)).toThrow();

      // Active user succeeds and returns the object whose plain fields stay unwrapped
      const allowed = transformedQuery.ping.resolve!(
        undefined,
        {},
        { userPayload: { userRecord: { IsActive: true } } },
        {} as never,
      );
      expect(allowed).toEqual({ ID: '1', Name: 'Alpha', Description: 'Test' });
    });
  });
});
