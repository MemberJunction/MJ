import { LogError } from '@memberjunction/core';
import type { MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { GetArtifactPageCacheWindow, type ArtifactRenderModel, type IPageSpec } from '@memberjunction/public-pages-core';
import { ArtifactSnapshotSigner, IsFreshSnapshot, SnapshotDigest, type SnapshotPayload } from '../artifactHosting/ArtifactSnapshotSigner.js';
import { EmbedRecipe, MatchesPageEmbed, PageEmbeds } from '../artifactHosting/PageEmbeds.js';
import type { PagesDataAccess } from './pagesData.js';

export interface RenderedPage {
    Html: string;
    Csp: string;
    ETag?: string;
}

interface PublishedSpec {
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
    Spec: IPageSpec;
}

export async function VerifiedPageModels(data: PagesDataAccess, resolved: PublishedSpec, now: Date) {
    const { Page, Version, Spec } = resolved;
    const models: Record<string, ArtifactRenderModel> = Object.create(null);
    const evidence = new Map<string, SnapshotPayload>();
    const embeds = PageEmbeds(Spec);
    if (!embeds.length) return { Models: models, Evidence: evidence, HasEmbeds: false, Complete: true };
    const signer = new ArtifactSnapshotSigner();
    signer.Register(data.Provider);
    const rows = await data.LoadPageEmbedRenditions(Version.ID).catch(() => {
        // Do not log raw provider errors or evidence from the privileged lookup.
        LogError('[Pages] Could not load artifact approvals for Page version ' + Version.ID);
        return [];
    });
    for (const embed of embeds) {
        const key = EmbedRecipe(Version.ID, embed);
        const matches = rows.filter(row => row.RecipeKey === key);
        if (matches.length !== 1) continue;
        const payload = signer.Read(matches[0])?.Payload;
        if (!payload || payload.State !== 'Approved' || !IsFreshSnapshot(payload, now) ||
            !MatchesPageEmbed(payload, embed, Page.ID, Version.ID, Spec) || !payload.Model.Verified ||
            payload.Model.Audience !== embed.Props.Audience || payload.Model.Withdrawn) continue;
        evidence.set(embed.BlockID, payload);
        models[embed.BlockID] = payload.Model;
    }
    return { Models: models, Evidence: evidence, HasEmbeds: true, Complete: evidence.size === embeds.length };
}

export function IsPublishedPair(page: MJPageEntity | null, version: MJPageVersionEntity | null): boolean {
    return page?.Status === 'Published' && version?.Status === 'Published' && UUIDsEqual(page.CurrentPublishedVersionID, version.ID) &&
        UUIDsEqual(version.PageID, page.ID);
}

export function StaticPageCacheControl(ttl?: number | null): string {
    const { FreshSeconds, StaleSeconds } = GetArtifactPageCacheWindow(ttl);
    if (!FreshSeconds) return 'public, max-age=0, must-revalidate';
    return 'public, max-age=0, s-maxage=' + FreshSeconds + ', stale-while-revalidate=' + StaleSeconds;
}

export function MatchesPageETag(header: string | undefined, tag: string): boolean {
    const opaqueTag = tag.replace(/^W\//, '');
    return !!header?.split(',').some(value => value.trim() === '*' || value.trim().replace(/^W\//, '') === opaqueTag);
}

/** Reuse only after a fresh publication and evidence check. One generation per version/variant. */
export class CompiledPageCache {
    private readonly entries = new Map<string, { Key: string; Document: RenderedPage; Until: number }>();

    public Render(identity: string, inputs: object, now: number, render: () => RenderedPage): RenderedPage {
        // Entries are ordered by insertion, so expiry only walks the stale prefix.
        for (const [id, entry] of this.entries) {
            if (entry.Until > now) break;
            this.entries.delete(id);
        }
        const key = SnapshotDigest({ RendererVersion: 1, inputs });
        const cached = this.entries.get(identity);
        if (cached?.Key === key) return cached.Document;
        const document = render();
        if (document.ETag) {
            // Evict idle or superseded versions after a five-minute sweep interval.
            this.entries.delete(identity);
            this.entries.set(identity, { Key: key, Document: document, Until: now + 300_000 });
        }
        return document;
    }
}
