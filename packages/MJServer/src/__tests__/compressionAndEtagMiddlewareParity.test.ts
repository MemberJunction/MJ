import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import zlib from 'node:zlib';
import express from 'express';
import ts from 'typescript';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ComputeWeakETag,
  CreateCompressionAndEtagMiddleware,
  DoesIfNoneMatchMatch,
  EnableGraphQLCompressionHits,
  NegotiateContentEncoding,
  PrecompressedResponseCache,
  SharedPrecompressedResponseCache,
} from '../http/compressionAndEtagMiddleware.js';

type FunctionLikeNode =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration;

function isFunctionLikeNode(node: ts.Node): node is FunctionLikeNode {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function resolveFunctionName(node: FunctionLikeNode, sf: ts.SourceFile): string {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && node.name) {
    return node.name.getText(sf);
  }
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent)) {
    return parent.name.getText(sf);
  }
  if (ts.isPropertyAssignment(parent)) {
    return parent.name.getText(sf);
  }
  if (ts.isBinaryExpression(parent) && parent.right === node) {
    return parent.left.getText(sf);
  }
  const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `<anon@${lc.line + 1}:${lc.character + 1}>`;
}

function measureLogicalOperatorSequence(expr: ts.Expression): number {
  let score = 0;
  let prevOp: ts.SyntaxKind | null = null;
  const walkExpr = (node: ts.Node): void => {
    if (ts.isParenthesizedExpression(node)) {
      walkExpr(node.expression);
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      const op = node.operatorToken.kind;
      walkExpr(node.left);
      if (op !== prevOp) {
        score += 1;
        prevOp = op;
      }
      walkExpr(node.right);
      return;
    }
    prevOp = null;
    ts.forEachChild(node, (child) => {
      if (!isFunctionLikeNode(child)) {
        walkExpr(child);
      }
    });
  };
  walkExpr(expr);
  return score;
}

function measureCognitiveComplexity(fnNode: FunctionLikeNode, includeNested = false): number {
  let score = 0;

  const visitElseIf = (ifNode: ts.IfStatement, nesting: number): void => {
    score += 1;
    visit(ifNode.expression, nesting);
    visit(ifNode.thenStatement, nesting + 1);
    if (ifNode.elseStatement) {
      if (ts.isIfStatement(ifNode.elseStatement)) {
        visitElseIf(ifNode.elseStatement, nesting);
      } else {
        score += 1;
        visit(ifNode.elseStatement, nesting + 1);
      }
    }
  };

  const visit = (node: ts.Node, nesting: number): void => {
    if (node !== fnNode && isFunctionLikeNode(node)) {
      if (includeNested) {
        ts.forEachChild(node, (child) => visit(child, nesting + 1));
      }
      return;
    }
    if (ts.isIfStatement(node)) {
      score += 1 + nesting;
      visit(node.expression, nesting);
      visit(node.thenStatement, nesting + 1);
      if (node.elseStatement) {
        if (ts.isIfStatement(node.elseStatement)) {
          visitElseIf(node.elseStatement, nesting);
        } else {
          score += 1;
          visit(node.elseStatement, nesting + 1);
        }
      }
      return;
    }
    if (
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isSwitchStatement(node) ||
      ts.isCatchClause(node) ||
      ts.isConditionalExpression(node)
    ) {
      score += 1 + nesting;
      ts.forEachChild(node, (child) => visit(child, nesting + 1));
      return;
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      score += measureLogicalOperatorSequence(node);
      return;
    }
    ts.forEachChild(node, (child) => visit(child, nesting));
  };

  ts.forEachChild(fnNode, (child) => visit(child, 0));
  return score;
}

describe('compressionAndEtagMiddleware DesignQualityGate & Public Exports', () => {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const sourcePath = resolve(currentDir, '../http/compressionAndEtagMiddleware.ts');
  const indexPath = resolve(currentDir, '../index.ts');

  it('preserves all public exports on the module and server index entry point', () => {
    expect(typeof CreateCompressionAndEtagMiddleware).toBe('function');
    expect(typeof EnableGraphQLCompressionHits).toBe('function');
    expect(typeof PrecompressedResponseCache).toBe('function');
    expect(SharedPrecompressedResponseCache).toBeInstanceOf(PrecompressedResponseCache);
    expect(typeof NegotiateContentEncoding).toBe('function');
    expect(typeof ComputeWeakETag).toBe('function');
    expect(typeof DoesIfNoneMatchMatch).toBe('function');

    const indexSource = readFileSync(indexPath, 'utf8');
    const indexFile = ts.createSourceFile(indexPath, indexSource, ts.ScriptTarget.Latest, true);
    const exportedNames = new Set<string>();
    for (const stmt of indexFile.statements) {
      if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const spec of stmt.exportClause.elements) {
          exportedNames.add(spec.name.text);
        }
      }
    }
    for (const expectedSymbol of [
      'CreateCompressionAndEtagMiddleware',
      'PrecompressedResponseCache',
      'SharedPrecompressedResponseCache',
      'NegotiateContentEncoding',
      'ComputeWeakETag',
      'DoesIfNoneMatchMatch',
    ]) {
      expect(exportedNames.has(expectedSymbol)).toBe(true);
    }
  });

  it('keeps every function at Cognitive Complexity <= 15, <= 4 parameters, and total Cognitive < 357', () => {
    const sourceText = readFileSync(sourcePath, 'utf8');
    const sf = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

    const functions: Array<{ Name: string; Line: number; Cog: number; NestedCog: number; Params: number }> = [];
    const walk = (node: ts.Node): void => {
      if (isFunctionLikeNode(node)) {
        const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        functions.push({
          Name: resolveFunctionName(node, sf),
          Line: lc.line + 1,
          Cog: measureCognitiveComplexity(node, false),
          NestedCog: measureCognitiveComplexity(node, true),
          Params: node.parameters.length,
        });
      }
      ts.forEachChild(node, walk);
    };
    walk(sf);

    expect(functions.length).toBeGreaterThan(0);

    expect(functions.some((f) => f.Name === 'CreateCompressionAndEtagMiddleware')).toBe(true);

    const violations = functions.filter((f) => f.Cog > 15 || f.NestedCog > 15);
    expect(violations).toEqual([]);

    const paramViolations = functions.filter((f) => f.Params >= 5);
    expect(paramViolations).toEqual([]);

    const totalNonNestedCog = functions.reduce((sum, f) => sum + f.Cog, 0);
    expect(totalNonNestedCog).toBeLessThan(357);

    let totalTopLevelNestedCog = 0;
    const walkTopLevel = (node: ts.Node): void => {
      if (isFunctionLikeNode(node)) {
        totalTopLevelNestedCog += measureCognitiveComplexity(node, true);
        return;
      }
      ts.forEachChild(node, walkTopLevel);
    };
    walkTopLevel(sf);
    expect(totalTopLevelNestedCog).toBeLessThan(357);

    const isNonExecutableNode = (n: ts.Node): boolean =>
      ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeNode(n) || ts.isTypeParameterDeclaration(n) || ts.isImportDeclaration(n);

    let executableStatements = 0;
    const normTokens: Array<{ kind: ts.SyntaxKind; line: number }> = [];
    const collectExecutableMetrics = (node: ts.Node): void => {
      if (isNonExecutableNode(node)) return;
      if (ts.isStatement(node) && !ts.isBlock(node) && !ts.isEmptyStatement(node)) {
        executableStatements++;
      }
      if (node.getChildCount(sf) === 0) {
        if (node.kind !== ts.SyntaxKind.EndOfFileToken) {
          normTokens.push({
            kind: node.kind,
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          });
        }
        return;
      }
      for (const child of node.getChildren(sf)) {
        collectExecutableMetrics(child);
      }
    };
    collectExecutableMetrics(sf);

    expect(executableStatements).toBeLessThanOrEqual(Math.floor(419 * 1.15));
    expect(normTokens.length).toBeLessThanOrEqual(Math.floor(4730 * 1.25));

    const seenWindows = new Map<string, number>();
    const clonePairs: Array<{ lineA: number; lineB: number }> = [];
    for (let i = 0; i <= normTokens.length - 40; i++) {
      const sig = normTokens
        .slice(i, i + 40)
        .map((t) => t.kind)
        .join(',');
      const prev = seenWindows.get(sig);
      if (prev !== undefined && normTokens[i].line > normTokens[prev + 39].line) {
        clonePairs.push({ lineA: normTokens[prev].line, lineB: normTokens[i].line });
      } else if (prev === undefined) {
        seenWindows.set(sig, i);
      }
    }
    expect(clonePairs).toEqual([]);
  });
});

describe('NegotiateContentEncoding & DoesIfNoneMatchMatch & PrecompressedResponseCache Parity', () => {
  it('negotiates content encodings with q-weights, wildcards, arrays, and explicit rejections', () => {
    expect(NegotiateContentEncoding(undefined)).toBe('identity');
    expect(NegotiateContentEncoding('')).toBe('identity');
    expect(NegotiateContentEncoding('   ')).toBe('identity');
    expect(NegotiateContentEncoding(['gzip;q=0.7', 'br;q=0.9'])).toBe('br');
    expect(NegotiateContentEncoding('br;q=0, gzip;q=0.5')).toBe('gzip');
    expect(NegotiateContentEncoding('br;q=0, gzip;q=0, *;q=0.8')).toBe('identity');
    expect(NegotiateContentEncoding('*;q=0.5')).toBe('br');
    expect(NegotiateContentEncoding('deflate, *;q=0.4, gzip;q=0.9')).toBe('gzip');
    expect(NegotiateContentEncoding('BR;Q=0.8, GZIP;Q=0.8')).toBe('br');
    expect(NegotiateContentEncoding('br;q=not-a-number')).toBe('br');
    expect(NegotiateContentEncoding('br;q=5, gzip;q=0.9')).toBe('br');
    expect(NegotiateContentEncoding('br;q=-1, gzip;q=0.1')).toBe('gzip');
  });

  it('matches weak/strong ETags, comma lists, arrays, and wildcards per RFC 9110', () => {
    const tag = ComputeWeakETag(Buffer.from('hello-world', 'utf8'));
    expect(tag).toMatch(/^W\/"[A-Za-z0-9_-]{22}"$/);
    const strongTag = tag.slice(2);

    expect(DoesIfNoneMatchMatch(undefined, tag)).toBe(false);
    expect(DoesIfNoneMatchMatch('', tag)).toBe(false);
    expect(DoesIfNoneMatchMatch(tag, '')).toBe(false);
    expect(DoesIfNoneMatchMatch('*', tag)).toBe(true);
    expect(DoesIfNoneMatchMatch(strongTag, tag)).toBe(true);
    expect(DoesIfNoneMatchMatch([`W/"other"`, ` ${strongTag} `], tag)).toBe(true);
    expect(DoesIfNoneMatchMatch(`"other1", w/${strongTag}`, tag)).toBe(true);
    expect(DoesIfNoneMatchMatch(`"other1", "other2"`, tag)).toBe(false);
  });

  it('enforces PrecompressedResponseCache LRU eviction, overwrite accounting, oversized skip, and Clear()', () => {
    const cache = new PrecompressedResponseCache();
    const fourMb = Buffer.alloc(4 * 1024 * 1024, 1);
    const nineMb = Buffer.alloc(9 * 1024 * 1024, 2);

    cache.Set('oversize', nineMb);
    expect(cache.Size).toBe(0);
    expect(cache.TotalBytes).toBe(0);

    for (let i = 0; i < 8; i++) {
      cache.Set(`k${i}`, Buffer.from(fourMb));
    }
    expect(cache.Size).toBe(8);
    expect(cache.TotalBytes).toBe(32 * 1024 * 1024);

    // Promote k0 via Get, then add k8 so k1 (LRU) is evicted instead of k0
    expect(cache.Get('k0')).toBeDefined();
    cache.Set('k8', Buffer.from(fourMb));
    expect(cache.Get('k1')).toBeUndefined();
    expect(cache.Get('k0')).toBeDefined();
    expect(cache.Size).toBe(8);

    // Overwrite updates total byte accounting cleanly
    const small = Buffer.from('tiny');
    cache.Set('k0', small);
    expect(cache.TotalBytes).toBe(7 * fourMb.byteLength + small.byteLength);

    cache.Clear();
    expect(cache.Size).toBe(0);
    expect(cache.TotalBytes).toBe(0);
  });
});

describe('CreateCompressionAndEtagMiddleware HTTP Parity', () => {
  let server: http.Server;
  let port: number;
  let cache: PrecompressedResponseCache;

  beforeEach(() => {
    cache = new PrecompressedResponseCache();
  });

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  async function startApp(
    setup: (app: express.Application) => void,
    beforeMiddleware?: (app: express.Application) => void,
  ): Promise<void> {
    const app = express();
    beforeMiddleware?.(app);
    app.use(CreateCompressionAndEtagMiddleware(cache, { maxConcurrent: 1, asyncMinBytes: 64 * 1024 }));
    setup(app);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address');
    }
    port = address.port;
  }

  async function sendHttp(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
    return new Promise((done, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path, headers }, async (res) => {
        const raw = await buffer(res);
        done({ status: res.statusCode ?? 0, headers: res.headers, body: raw });
      });
      req.on('error', reject);
      if (body !== undefined) {
        req.write(body);
      }
      req.end();
    });
  }

  it('keeps responses under 1 KB uncompressed with Content-Length and computes weak ETag for JSON', async () => {
    await startApp((app) => {
      app.get('/tiny-json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end('{"ok":true}');
      });
      app.get('/tiny-text', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.end('hello');
      });
    });

    const jsonRes = await sendHttp('GET', '/tiny-json', { 'Accept-Encoding': 'br, gzip' });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers['content-encoding']).toBeUndefined();
    expect(jsonRes.headers['content-length']).toBe('11');
    expect(jsonRes.headers['vary']).toBe('Accept-Encoding');
    expect(jsonRes.headers['etag']).toBe(ComputeWeakETag(Buffer.from('{"ok":true}')));
    expect(jsonRes.body.toString('utf8')).toBe('{"ok":true}');

    const textRes = await sendHttp('GET', '/tiny-text', { 'Accept-Encoding': 'br' });
    expect(textRes.status).toBe(200);
    expect(textRes.headers['content-encoding']).toBeUndefined();
    expect(textRes.headers['etag']).toBeUndefined();
    expect(textRes.headers['content-length']).toBe('5');
  });

  it('appends Accept-Encoding to existing Vary header without duplicating it', async () => {
    const bigJson = JSON.stringify({ items: Array.from({ length: 60 }, (_, i) => `value-${i}`) });
    await startApp((app) => {
      app.get('/vary-origin', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Vary', 'Origin');
        res.end(bigJson);
      });
      app.get('/vary-already', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Vary', 'Origin, Accept-Encoding');
        res.end(bigJson);
      });
    });

    const r1 = await sendHttp('GET', '/vary-origin', { 'Accept-Encoding': 'br' });
    expect(r1.headers['vary']).toBe('Origin, Accept-Encoding');

    const r2 = await sendHttp('GET', '/vary-already', { 'Accept-Encoding': 'br' });
    expect(r2.headers['vary']).toBe('Origin, Accept-Encoding');
  });

  it('passes through non-compressible request and response content types and Uint8Array / latin1 chunks', async () => {
    const bigText = 'abcdefghij'.repeat(200);
    await startApp((app) => {
      app.post('/binary-req', (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ payload: 'x'.repeat(2000), ct: req.headers['content-type'] }));
      });
      app.get('/image-res', (_req, res) => {
        res.setHeader('Content-Type', 'image/png');
        res.write(Buffer.from([1, 2, 3]));
        res.end(new Uint8Array([4, 5, 6]));
      });
      app.get('/uint8-text', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=latin1');
        res.write(new TextEncoder().encode(bigText.slice(0, 1000)));
        res.end(bigText.slice(1000), 'latin1');
      });
    });

    const binaryReq = await sendHttp('POST', '/binary-req', { 'Content-Type': 'application/octet-stream', 'Accept-Encoding': 'br' }, 'raw-bytes');
    expect(binaryReq.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(binaryReq.body.toString('utf8')).ct).toBe('application/octet-stream');

    const imageRes = await sendHttp('GET', '/image-res', { 'Accept-Encoding': 'br, gzip' });
    expect(imageRes.headers['content-encoding']).toBeUndefined();
    expect(Array.from(imageRes.body)).toEqual([1, 2, 3, 4, 5, 6]);

    const textRes = await sendHttp('GET', '/uint8-text', { 'Accept-Encoding': 'gzip' });
    expect(textRes.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(textRes.body).toString('latin1')).toBe(bigText);
  });

  it('invokes pending end callbacks when end is called again during async compression and rejects writes during pendingEnd', async () => {
    const events: string[] = [];
    const bigPayload = JSON.stringify({ data: 'z'.repeat(80 * 1024) });
    const writeErrors: Array<string> = [];

    await startApp((app) => {
      app.get('/pending-ops', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(bigPayload, () => events.push('first-end'));
        // Calling write while pendingEnd is true must reject via microtask callback
        const ok = res.write('extra', (err) => {
          if (err) writeErrors.push(err.message);
        });
        expect(ok).toBe(false);
        // Second end during pendingEnd attaches to 'finish'
        res.end(() => events.push('second-end'));
      });
    });

    const res = await sendHttp('GET', '/pending-ops', { 'Accept-Encoding': 'br' });
    expect(res.status).toBe(200);
    expect(zlib.brotliDecompressSync(res.body).toString('utf8')).toBe(bigPayload);
    await vi.waitFor(() => expect(events).toEqual(['first-end', 'second-end']));
    expect(writeErrors).toEqual(['write after end']);
  });

  it('falls back cleanly when EnableGraphQLCompressionHits has no identity match or custom end wrapper', async () => {
    const body = JSON.stringify({ data: { ok: 'v'.repeat(2000) } });
    await startApp((app) => {
      app.post('/gql-miss', (_req, res) => {
        EnableGraphQLCompressionHits(res, () => undefined);
        res.setHeader('Content-Type', 'application/json');
        res.send(body);
      });
    });

    // Warm cache on first request, hit cache on second
    const first = await sendHttp('POST', '/gql-miss', { 'Accept-Encoding': 'br' });
    expect(first.headers['content-encoding']).toBe('br');
    expect(zlib.brotliDecompressSync(first.body).toString('utf8')).toBe(body);

    const second = await sendHttp('POST', '/gql-miss', { 'Accept-Encoding': 'br' });
    expect(second.headers['content-encoding']).toBe('br');
    expect(second.body.equals(first.body)).toBe(true);
  });

  it('does not double-end responses when prior middleware wraps res.end and returns undefined', async () => {
    // 20 KB takes the synchronous compression path (< asyncMinBytes=64 KB) where sendCompressedPayload returns OriginalEnd(...)
    const syncPayload = JSON.stringify({ data: 'w'.repeat(20 * 1024) });
    let rawEndCalls = 0;

    await startApp(
      (app) => {
        app.get('/wrapped-end', (_req, res) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(syncPayload);
        });
      },
      (app) => {
        // Simulate middleware like express-session mounted before CreateCompressionAndEtagMiddleware
        // that wraps res.end and returns undefined instead of res.
        app.use((_req, res, next) => {
          const origEnd = res.end.bind(res);
          res.end = ((...args: Parameters<typeof res.end>) => {
            rawEndCalls++;
            origEnd(...args);
            return undefined as unknown as express.Response;
          }) as typeof res.end;
          next();
        });
      },
    );

    const first = await sendHttp('GET', '/wrapped-end', { 'Accept-Encoding': 'gzip' });
    expect(first.status).toBe(200);
    expect(first.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(first.body).toString('utf8')).toBe(syncPayload);
    expect(rawEndCalls).toBe(1);

    // Conditional 304 must also invoke the wrapped end exactly once
    const etag = String(first.headers['etag'] ?? '');
    expect(etag.length).toBeGreaterThan(0);
    const notMod = await sendHttp('GET', '/wrapped-end', { 'If-None-Match': etag });
    expect(notMod.status).toBe(304);
    expect(rawEndCalls).toBe(2);
  });
});
