/**
 * @module @memberjunction/messaging-adapters
 * @description Sends a file in a Teams 1:1 chat. The reply card has a button for each file type of its
 * artifact. On a click, the bot makes the file and sends Teams's card that asks to upload it. When the
 * user clicks Allow, Teams gives the bot an upload URL in the user's OneDrive. The bot uploads the file
 * there and changes the upload card into a card that opens the file.
 */

import type { Attachment, FileConsentCard, FileConsentCardResponse, FileInfoCard, FileUploadInfo } from 'botbuilder';
import { UUIDMap, uuidv4 } from '@memberjunction/global';
import { ArtifactFile, ArtifactFileType } from '../base/artifact-file-exporter.js';

/** The `action` value of a click on a file button. */
const FILE_OFFER_ACTION = 'mj:file_offer';

/** Content type of the card that asks the user to allow a file. */
const FILE_CONSENT_CARD_TYPE = 'application/vnd.microsoft.teams.card.file.consent';

/** Content type of the card that shows an uploaded file in the chat. */
const FILE_INFO_CARD_TYPE = 'application/vnd.microsoft.teams.card.file.info';

/**
 * Bytes sent in one upload request. OneDrive accepts at most 60 MiB in one request and asks for
 * parts that are a multiple of 320 KiB: 25 × 320 KiB.
 */
const UPLOAD_PART_BYTES = 25 * 320 * 1024;

/** Maximum time allowed for uploading a single part to OneDrive/SharePoint. */
const UPLOAD_PART_TIMEOUT_MS = 30_000;

/** Host suffixes allowed for Teams OneDrive/SharePoint file consent upload URLs. */
const ALLOWED_TEAMS_UPLOAD_HOST_SUFFIXES = [
    'sharepoint.com',
    'sharepoint.us',
    'sharepoint-mil.us',
    'sharepoint.de',
    'sharepoint.cn',
    'onedrive.com',
    '1drv.com',
    'storage.live.com',
] as const;

/**
 * Returns true when `rawUrl` is a valid HTTPS SharePoint or OneDrive upload URL on a supported cloud
 * with no embedded credentials or non-standard port.
 */
export function IsAllowedTeamsUploadUrl(rawUrl: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        return false;
    }
    if (parsed.port !== '' && parsed.port !== '443') {
        return false;
    }
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_TEAMS_UPLOAD_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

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

/** The user's click on a file button. */
export interface FileOfferClick {
    /** The artifact the file is made from. */
    ArtifactID: string;
    /** The key of the file type the user chose. */
    FileTypeKey: string;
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

/**
 * A button for each file type of the artifact, for the reply card, for example "Word file". The
 * button carries the artifact ID and the file type. The file is made as the user who clicks.
 */
export function BuildFileButtons(artifactId: string, fileTypes: ArtifactFileType[]): Array<Record<string, unknown>> {
    return fileTypes.map((type) => ({
        type: 'Action.Submit',
        title: `${type.Name} file`,
        data: { action: FILE_OFFER_ACTION, mj_artifact: artifactId, mj_file: type.Key },
    }));
}

/** True when the activity value is a click on a file button. */
export function IsFileOfferClick(value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as Record<string, unknown>)['action'] === FILE_OFFER_ACTION;
}

/** Reads the user's click on a file button, or `null` when it is not one. */
export function ReadFileOfferClick(value: unknown): FileOfferClick | null {
    if (!IsFileOfferClick(value)) {
        return null;
    }
    const fields = value as Record<string, unknown>;
    const artifactId = fields['mj_artifact'];
    const fileTypeKey = fields['mj_file'];
    if (typeof artifactId !== 'string' || !artifactId || typeof fileTypeKey !== 'string' || !fileTypeKey) {
        return null;
    }
    return { ArtifactID: artifactId, FileTypeKey: fileTypeKey };
}

/** Teams's card that asks the user to allow the upload. It carries `fileId` back on Allow and Decline. */
export function BuildFileConsentCard(file: ArtifactFile, fileId: string): Attachment {
    const card: FileConsentCard = {
        description: file.Description,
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
 * @returns The time OneDrive created the stored file, or `null` when OneDrive does not say. When
 * OneDrive already has a file with the name, it keeps that file and gives its earlier time.
 * @throws When the upload URL refuses a part.
 */
export async function UploadFileToTeams(
    uploadInfo: TeamsUploadInfo,
    data: Uint8Array,
    partBytes: number = UPLOAD_PART_BYTES,
    timeoutMs: number = UPLOAD_PART_TIMEOUT_MS,
): Promise<Date | null> {
    if (!IsAllowedTeamsUploadUrl(uploadInfo.uploadUrl)) {
        throw new Error(`Refused Teams upload URL for ${uploadInfo.name}: host is not an allowed SharePoint or OneDrive endpoint`);
    }
    let lastResponse: Response | null = null;
    for (let start = 0; start < data.length; start += partBytes) {
        const part = data.slice(start, Math.min(start + partBytes, data.length));
        lastResponse = await fetch(uploadInfo.uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Range': `bytes ${start}-${start + part.length - 1}/${data.length}` },
            body: part,
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!lastResponse.ok) {
            throw new Error(`The upload of ${uploadInfo.name} failed: HTTP ${lastResponse.status}`);
        }
    }
    return lastResponse ? readCreatedTime(lastResponse) : null;
}

/** The creation time of the stored file in OneDrive's answer to the last part, or `null`. */
async function readCreatedTime(response: Response): Promise<Date | null> {
    try {
        const item = await response.json() as { createdDateTime?: unknown };
        const created = typeof item.createdDateTime === 'string' ? new Date(item.createdDateTime) : null;
        return created && !Number.isNaN(created.getTime()) ? created : null;
    } catch {
        // The answer has no JSON body.
        return null;
    }
}

/** The upload details, or `null` when Teams left one out. */
function completeUploadInfo(info: FileUploadInfo | undefined): TeamsUploadInfo | null {
    if (!info?.name || !info.uploadUrl || !info.contentUrl || !info.uniqueId || !info.fileType) {
        return null;
    }
    return { name: info.name, uploadUrl: info.uploadUrl, contentUrl: info.contentUrl, uniqueId: info.uniqueId, fileType: info.fileType };
}
