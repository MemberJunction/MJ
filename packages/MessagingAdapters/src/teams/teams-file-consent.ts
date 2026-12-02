/**
 * @module @memberjunction/messaging-adapters
 * @description Sends a file in a Teams 1:1 chat. First a card asks whether the user wants the file.
 * On Yes, the bot makes the file and sends Teams's card that asks to upload it. When the user clicks
 * Allow, Teams gives the bot an upload URL in the user's OneDrive. The bot uploads the file there and
 * posts a card that opens it.
 */

import type { Attachment, FileConsentCard, FileConsentCardResponse, FileInfoCard, FileUploadInfo } from 'botbuilder';
import { UUIDMap, uuidv4 } from '@memberjunction/global';
import { DataFile } from '../base/artifact-csv.js';
import { DescribeRowCount } from '../base/artifact-preview.js';
import { BuildAdaptiveCard } from './teams-card-builder.js';

/** The `action` value of a click on a question card that offers a file. */
const FILE_OFFER_ACTION = 'mj:file_offer';

/** Content type of an Adaptive Card. */
const ADAPTIVE_CARD_TYPE = 'application/vnd.microsoft.card.adaptive';

/** Content type of the card that asks the user to allow a file. */
const FILE_CONSENT_CARD_TYPE = 'application/vnd.microsoft.teams.card.file.consent';

/** Content type of the card that shows an uploaded file in the chat. */
const FILE_INFO_CARD_TYPE = 'application/vnd.microsoft.teams.card.file.info';

/**
 * Bytes sent in one upload request. OneDrive accepts at most 60 MiB in one request and asks for
 * parts that are a multiple of 320 KiB: 25 × 320 KiB.
 */
const UPLOAD_PART_BYTES = 25 * 320 * 1024;

/** An upload URL and the file details Teams gives when the user clicks Allow. */
export type TeamsUploadInfo = Required<Pick<FileUploadInfo, 'name' | 'uploadUrl' | 'contentUrl' | 'uniqueId' | 'fileType'>>;

/** The user's click on a file consent card. */
export interface FileConsentClick {
    /** True for Allow, false for Decline. */
    Accepted: boolean;
    /** The ID of the pending file that the card names. */
    FileID: string;
    /** The upload URL and file details, on Allow. */
    UploadInfo: TeamsUploadInfo | null;
}

/** The user's click on a question card that offers a file. */
export interface FileOfferClick {
    /** True for Yes, false for No. */
    Accepted: boolean;
    /** The ID of the pending offer that the card names. */
    OfferID: string;
}

/** A value waiting for a user's click. */
interface PendingValue<T> {
    Value: T;
    /** Teams ID of the user who may click. */
    SenderID: string;
    ExpiresAt: number;
}

/**
 * Values that wait in memory for a user's click on a card, until the click or until they expire. The
 * card carries only the random ID of the value. A click that reaches another server process finds
 * no value.
 */
export class PendingTeamsClicks<T> {
    private readonly values = new UUIDMap<PendingValue<T>>();

    /** @param ttlMs - Time a value waits for the click. */
    public constructor(private readonly ttlMs: number) {}

    /** Keeps the value for the user, and returns the ID that the card carries. */
    public Add(value: T, senderId: string): string {
        this.removeExpired();
        const id = uuidv4();
        this.values.Set(id, { Value: value, SenderID: senderId, ExpiresAt: Date.now() + this.ttlMs });
        return id;
    }

    /** Removes the value and returns it, or returns `null` when it expired or waits for another user. */
    public Take(id: string, senderId: string): T | null {
        const pending = this.values.Get(id);
        if (!pending || pending.SenderID !== senderId) {
            return null;
        }
        this.values.Delete(id);
        return pending.ExpiresAt > Date.now() ? pending.Value : null;
    }

    private removeExpired(): void {
        const now = Date.now();
        for (const [id, pending] of this.values) {
            if (pending.ExpiresAt <= now) {
                this.values.Delete(id);
            }
        }
    }
}

/** The card that asks whether the user wants the file, for example "Do you want the CSV file?". */
export function BuildFileOfferCard(offerId: string, fileTypeName: string): Attachment {
    const answer = (title: 'Yes' | 'No') => ({
        type: 'Action.Submit',
        title,
        data: { action: FILE_OFFER_ACTION, mj_offer: offerId, mj_answer: title === 'Yes' ? 'yes' : 'no' },
    });
    const body = [{ type: 'TextBlock', text: `Do you want the ${fileTypeName} file?`, wrap: true }];
    return { contentType: ADAPTIVE_CARD_TYPE, content: BuildAdaptiveCard(body, [answer('Yes'), answer('No')]) };
}

/** The question card after the click: the text only, so the user cannot click again. */
export function BuildClosedFileOfferCard(text: string): Attachment {
    return { contentType: ADAPTIVE_CARD_TYPE, content: BuildAdaptiveCard([{ type: 'TextBlock', text, wrap: true }], []) };
}

/** True when the activity value is a click on a question card that offers a file. */
export function IsFileOfferClick(value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as Record<string, unknown>)['action'] === FILE_OFFER_ACTION;
}

/** Reads the user's click on a question card that offers a file, or `null` when it is not one. */
export function ReadFileOfferClick(value: unknown): FileOfferClick | null {
    if (!IsFileOfferClick(value)) {
        return null;
    }
    const fields = value as Record<string, unknown>;
    const offerId = fields['mj_offer'];
    const answer = fields['mj_answer'];
    if (typeof offerId !== 'string' || (answer !== 'yes' && answer !== 'no')) {
        return null;
    }
    return { Accepted: answer === 'yes', OfferID: offerId };
}

/** Teams's card that asks the user to allow the upload. It carries `fileId` back on Allow and Decline. */
export function BuildFileConsentCard(file: DataFile, fileId: string): Attachment {
    const card: FileConsentCard = {
        description: [`${DescribeRowCount(file.RowCount)} as a CSV file.`, file.Note].filter(Boolean).join(' '),
        sizeInBytes: file.Data.length,
        acceptContext: { mjFileId: fileId },
        declineContext: { mjFileId: fileId },
    };
    return { contentType: FILE_CONSENT_CARD_TYPE, name: file.FileName, content: card };
}

/** The card that shows the uploaded file in the chat and opens it. */
export function BuildFileInfoCard(uploadInfo: TeamsUploadInfo): Attachment {
    const card: FileInfoCard = { uniqueId: uploadInfo.uniqueId, fileType: uploadInfo.fileType };
    return { contentType: FILE_INFO_CARD_TYPE, contentUrl: uploadInfo.contentUrl, name: uploadInfo.name, content: card };
}

/** Reads the user's click from the value of a `fileConsent/invoke` activity, or `null` when it is not one of ours. */
export function ReadFileConsentClick(value: FileConsentCardResponse | undefined): FileConsentClick | null {
    const context: { mjFileId?: unknown } | undefined = value?.context;
    const fileId = context?.mjFileId;
    if (typeof fileId !== 'string' || (value?.action !== 'accept' && value?.action !== 'decline')) {
        return null;
    }
    return { Accepted: value.action === 'accept', FileID: fileId, UploadInfo: completeUploadInfo(value.uploadInfo) };
}

/**
 * Uploads the file to the upload URL Teams gave, in parts of at most `partBytes`.
 *
 * @throws When the upload URL refuses a part.
 */
export async function UploadFileToTeams(uploadInfo: TeamsUploadInfo, data: Uint8Array, partBytes: number = UPLOAD_PART_BYTES): Promise<void> {
    for (let start = 0; start < data.length; start += partBytes) {
        const part = data.slice(start, Math.min(start + partBytes, data.length));
        const response = await fetch(uploadInfo.uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Range': `bytes ${start}-${start + part.length - 1}/${data.length}` },
            body: part,
        });
        if (!response.ok) {
            throw new Error(`The upload of ${uploadInfo.name} failed: HTTP ${response.status}`);
        }
    }
}

/** The upload details, or `null` when Teams left one out. */
function completeUploadInfo(info: FileUploadInfo | undefined): TeamsUploadInfo | null {
    if (!info?.name || !info.uploadUrl || !info.contentUrl || !info.uniqueId || !info.fileType) {
        return null;
    }
    return { name: info.name, uploadUrl: info.uploadUrl, contentUrl: info.contentUrl, uniqueId: info.uniqueId, fileType: info.fileType };
}
