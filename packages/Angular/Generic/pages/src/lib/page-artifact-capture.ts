import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CapturePageArtifactSnapshotsOperation } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BlockRegistry, IPageBlock, IPageSpec, IsPageJsonObject, PageJsonValue, ParseAndSanitizePageSpec, Sha256Base64 } from '@memberjunction/public-pages-core';

/** Includes authenticated links, which also require a verified version number, and all replacement variants. */
export function PageArtifactBlockIDs(spec: IPageSpec): string[] {
    const ids: string[] = [];
    function visit(blocks: IPageBlock[]): void {
        for (const block of blocks) {
            if (block.Type === 'artifact-embed') ids.push(block.ID);
            if (block.Children) visit(block.Children);
        }
    }
    visit(spec.Blocks);
    for (const variant of Object.values(spec.VariantOverrides ?? {})) visit(variant.ReplaceBlocks ?? []);
    return ids;
}

function digest(text: string): string {
    return Array.from(atob(Sha256Base64(text)), byte => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

/** Mirror MJServer's CanonicalSnapshotJson. Preserve array order and sort object keys recursively. */
function canonicalDigest(spec: IPageSpec): string {
    return digest(JSON.stringify(spec, (_key: string, value: PageJsonValue) => IsPageJsonObject(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value));
}

/**
 * One reviewed draft. The capture operation checks canonical JSON. The publish action separately
 * guards the original persisted text, including fields removed by sanitization. Neither hash grants access.
 */
export class PageArtifactCapture {
    // Keep the provider out of serialized event objects. A capture cannot be reused on a different connection.
    readonly #provider: IMetadataProvider;

    private constructor(
        provider: IMetadataProvider,
        public readonly ExpectedSpecDigest: string,
        private readonly pageID: string,
        private readonly versionID: string,
        private readonly userID: string,
    ) {
        this.#provider = provider;
    }

    public Matches(provider: IMetadataProvider, pageID: string, versionID: string, user: UserInfo, json: string): boolean {
        return this.#provider === provider && UUIDsEqual(pageID, this.pageID) && UUIDsEqual(versionID, this.versionID) &&
            UUIDsEqual(user.ID, this.userID) && this.ExpectedSpecDigest === digest(json);
    }

    /** Validate and capture before either host route. Ordinary pages make no remote request. */
    public static async ForDraft(provider: IMetadataProvider, user: UserInfo, pageID: string, versionID: string, json: string, registry?: BlockRegistry) {
        const parsed = ParseAndSanitizePageSpec(json, { Registry: registry });
        if (!parsed.Validation.Valid || !parsed.Spec) throw new Error('Review the draft and fix validation errors before publishing.');
        const ids = PageArtifactBlockIDs(parsed.Spec);
        if (!ids.length) return undefined;
        if (!user?.ID) throw new Error('Sign in before publishing artifacts.');
        const userID = user.ID;
        const expected = canonicalDigest(parsed.Spec);
        const result = await new CapturePageArtifactSnapshotsOperation().Execute({
            PageID: pageID, PageVersionID: versionID, ExpectedSpecDigest: expected,
        }, { provider, user });
        const output = result.Output;
        const captured = new Set(output?.CapturedBlockIDs);
        if (!result.Success || !output?.Success || !UUIDsEqual(output.PageID, pageID) ||
            !UUIDsEqual(output.PageVersionID, versionID) || output.SpecDigest !== expected ||
            captured.size !== ids.length || ids.some(id => !captured.has(id))) {
            throw new Error('Could not verify all artifact snapshots. Check the pinned versions, publishing permissions and public release policy.');
        }
        return new PageArtifactCapture(provider, digest(json), pageID, versionID, userID);
    }
}
