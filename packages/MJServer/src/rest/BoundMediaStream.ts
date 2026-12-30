import type { Request, Response } from 'express';
import type { Readable, Writable } from 'node:stream';
import { RunView, WellKnownUserSource, type IMetadataProvider } from '@memberjunction/core';
import type { MJFileEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { FileStorageEngine, type ByteRange } from '@memberjunction/storage';
import { StorageIdentity } from './StorageIdentity.js';
import type { AssetBinding } from '../artifactHosting/ArtifactSnapshotSigner.js';
import { ClassifyMediaRangeHeader, ClampOpenRangeToMaxBytes, ResolveSuffixRange } from './mediaRange.js';
import { OnGuestMediaRevoked } from './GuestMediaRevocation.js';

// Revalidate long-running public transfers every five seconds, including while a client stalls.
const RECHECK_MS = 5_000;
// Bound storage reads on seek requests to the same 16 MiB ceiling as authenticated media.
const MAX_TRANSFER_RANGE = 16 * 1024 * 1024;

export function ResolveBoundRange(header: string, size: number): ByteRange | null {
    const parsed = ClassifyMediaRangeHeader(header);
    if (parsed.Kind === 'suffix') {
        const range = ResolveSuffixRange(parsed.SuffixLength, size, MAX_TRANSFER_RANGE);
        return range ? { Start: range.start, End: range.end } : null;
    }
    if (parsed.Kind !== 'single' || !Number.isSafeInteger(parsed.Start) || parsed.Start >= size) return null;
    const range = ClampOpenRangeToMaxBytes({ start: parsed.Start, end: parsed.End }, MAX_TRANSFER_RANGE);
    return { Start: range.start, End: Math.min(size - 1, range.end) };
}

export function PumpBoundMedia(stream: Readable, res: Writable, check: () => Promise<boolean>, inviteID?: string, expiryMs?: number): void {
    let stopped = false;
    let checking = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
        stopped = true;
        clearInterval(timer);
        clearTimeout(expiry);
        unsubscribe?.();
        stream.destroy();
    };
    const abort = () => {
        cleanup();
        if (!res.destroyed) res.destroy();
    };
    const unsubscribe = inviteID ? OnGuestMediaRevoked(inviteID, abort) : undefined;
    const timer = setInterval(async () => {
        if (checking || stopped) return;
        checking = true;
        stream.pause();
        try {
            if (!await check()) abort();
            else if (!stopped && !res.writableNeedDrain) stream.resume();
        } catch { abort(); }
        finally { checking = false; }
    }, RECHECK_MS);
    if (expiryMs) expiry = setTimeout(abort, Math.max(0, expiryMs - Date.now()));
    res.once('close', cleanup);
    res.once('finish', cleanup);
    res.on('drain', () => { if (!stopped && !checking) stream.resume(); });
    stream.once('error', abort);
    stream.once('end', () => { if (!stopped) res.end(); });
    stream.on('data', (chunk: Buffer) => {
        // fls-guard: storage bytes from the exact authorized file and media binding only
        if (!stopped && !res.write(chunk)) stream.pause();
    });
}

/** Separate from the authenticated buffer fallback. This path requires real range support. */
export async function ServeBoundMedia(req: Request, res: Response, provider: IMetadataProvider, asset: AssetBinding,
    check: () => Promise<boolean>, inviteID?: string, expiryMs?: number): Promise<void> {
    const system = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!system?.IsActive) throw new Error('Missing storage identity.');
    const result = await RunView.FromMetadataProvider(provider).RunView<MJFileEntity>({
        EntityName: 'MJ: Files', ExtraFilter: "ID='" + EscapeSQLString(asset.FileID) + "'", BypassCache: true, ResultType: 'simple',
        Fields: ['ID', 'Name', 'ProviderID', 'ProviderKey', 'ContentType', '__mj_UpdatedAt']
    }, system);
    const file = result.Results?.[0];
    if (!result.Success || !file?.ProviderKey || !UUIDsEqual(file.ID, asset.FileID)) {
        res.status(404).end();
        return;
    }
    const object = await FileStorageEngine.Instance.ResolveFileObject(file, system, 'Read', provider);
    if (!object || object.ObjectKey !== file.ProviderKey || StorageIdentity(file, object.Account.ID) !== asset.StorageObjectDigest) {
        res.status(404).end();
        return;
    }
    const driver = object.Driver;
    if (!driver.SupportsStreaming) { res.status(501).end(); return; }
    const metadata = await driver.GetObjectMetadata({ fullPath: file.ProviderKey });
    const size = metadata?.size;
    if (!Number.isSafeInteger(size) || size <= 0 || (asset.SizeBytes != null && asset.SizeBytes !== size)) {
        res.status(404).end();
        return;
    }
    const range = req.headers.range ? ResolveBoundRange(req.headers.range, size) : undefined;
    if (range === null) { res.setHeader('Content-Range', 'bytes */' + size); res.status(416).end(); return; }
    res.setHeader('Content-Type', asset.ContentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.method === 'HEAD') { res.setHeader('Content-Length', String(size)); res.status(200).end(); return; }
    const opened = await driver.GetObjectStream({ fullPath: file.ProviderKey, Range: range });
    if (res.destroyed) { opened.Stream.destroy(); return; }
    const length = range ? range.End - range.Start + 1 : size;
    if ((range && (!opened.ContentRange || opened.ContentRange.Start !== range.Start || opened.ContentRange.End !== range.End ||
        opened.ContentRange.Total !== size)) || (opened.ContentLength != null && opened.ContentLength !== length)) {
        opened.Stream.destroy();
        res.status(501).end();
        return;
    }
    if (!await check().catch(() => false)) { opened.Stream.destroy(); res.status(404).end(); return; }
    if (range) res.setHeader('Content-Range', 'bytes ' + range.Start + '-' + range.End + '/' + size);
    res.setHeader('Content-Length', String(length));
    res.status(range ? 206 : 200);
    res.flushHeaders();
    PumpBoundMedia(opened.Stream, res, check, inviteID, expiryMs);
}
