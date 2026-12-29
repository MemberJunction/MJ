/**
 * Thin `BaseSingleton` facade delegating native Excel comment sync to
 * `@memberjunction/artifacts-core` (L0) with zero duplicated implementation logic.
 */

import { BaseSingleton } from '@memberjunction/global';
import {
    XlsxCommentSyncAdapter as CoreXlsxCommentSyncAdapter,
    type OfficeAnchoredCommentItem,
} from '@memberjunction/artifacts-core';

export class XlsxCommentSyncAdapter extends BaseSingleton<XlsxCommentSyncAdapter> {
    private readonly core = new CoreXlsxCommentSyncAdapter();

    public constructor() {
        super();
    }

    public static get Instance(): XlsxCommentSyncAdapter {
        return XlsxCommentSyncAdapter.getInstance<XlsxCommentSyncAdapter>();
    }

    public ParseXlsxComments(xlsxBytes: Uint8Array | ArrayBuffer): OfficeAnchoredCommentItem[] {
        return this.core.ParseXlsxComments(xlsxBytes);
    }

    public ApplyCommentsToXlsxBytes(
        xlsxBytes: Uint8Array | ArrayBuffer,
        comments: readonly OfficeAnchoredCommentItem[],
        fallbackAuthor = 'MemberJunction',
    ): { Bytes: Uint8Array; CommentsWritten: number } {
        return this.core.ApplyCommentsToXlsxBytes(xlsxBytes, comments, fallbackAuthor);
    }
}
