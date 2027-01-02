/** The rows and answers of the FSOME Data API are plain JSON objects. */
export type FsomeRecord = Record<string, unknown>;

export type FsomeTable = 'contacts' | 'companies' | 'funding_rounds';

export interface FsomePage {
    Results: FsomeRecord[];
    HasMore: boolean;
    NextCursor: string | null;
}

const BASE_URL = 'https://fsome.com/api/v2';
const TIMEOUT_MS = 30_000;

function isRecord(value: unknown): value is FsomeRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Company logos belong to the companies, so they are not passed on. */
function withoutLogo(row: FsomeRecord): FsomeRecord {
    return Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'logo_url'));
}

/** A small client for the FSOME Data API v2. Errors carry the API's explanation, never the key. */
export class FsomeClient {
    constructor(private readonly apiKey: string) {}

    public async Search(table: FsomeTable, filters: FsomeRecord, limit: number, cursor: string | null): Promise<FsomePage> {
        const answer = await this.post(`/${table}/search`, { filters, limit, ...(cursor ? { cursor } : {}) });
        const rows = Array.isArray(answer.data) ? answer.data.filter(isRecord) : [];
        return {
            Results: rows.map(withoutLogo),
            HasMore: answer.has_more === true,
            NextCursor: typeof answer.next_cursor === 'string' ? answer.next_cursor : null,
        };
    }

    /** The matching record, or null when nothing matches. */
    public async Enrich(table: 'contacts' | 'companies', match: FsomeRecord): Promise<FsomeRecord | null> {
        const answer = await this.post(`/${table}/enrich`, { ...match, allow_empty: true });
        return answer.found === true ? withoutLogo(answer) : null;
    }

    private async post(path: string, body: FsomeRecord): Promise<FsomeRecord> {
        const response = await fetch(BASE_URL + path, {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                Authorization: `Bearer ${this.apiKey}`,
                'Content-Type': 'application/json',
                'X-FSOME-Client': 'memberjunction',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const parsed: unknown = await response.json().catch(() => null);
        const answer = isRecord(parsed) ? parsed : {};
        if (!response.ok) {
            const detail = answer.detail ?? answer.message ?? 'no details';
            throw new Error(`FSOME answered ${response.status}: ${String(detail).slice(0, 300)}`);
        }
        return answer;
    }
}
