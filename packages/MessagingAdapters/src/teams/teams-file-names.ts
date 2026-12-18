/**
 * @module @memberjunction/messaging-adapters
 * @description Names of the files the bot uploads to a user's OneDrive. When OneDrive already has a
 * file with the name, Teams keeps that file and does not save the new one, so each name must be new.
 */

/** Milliseconds in one day. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days of counts to keep before the given date. Time zones span 26 hours, so at one time the local
 * dates of users can be up to two days apart.
 */
const KEPT_DAYS_BEFORE = 2;

/**
 * Gives each file a name with the user's date, and a counter from the second file with the same name
 * for the same user on the same day: "Actions 2026-12-01.csv", then "Actions 2026-12-01 (2).csv".
 * The counts are kept in memory, so they start again when the server restarts.
 */
export class TeamsFileNames {
    private readonly counts = new Map<string, number>();

    /**
     * The name for the user's next file.
     *
     * @param fileName The file name, with its extension.
     * @param userId The Teams ID of the user who gets the file.
     * @param date The user's date, as YYYY-MM-DD.
     */
    public Next(fileName: string, userId: string, date: string): string {
        this.forgetOldDays(date);
        const key = `${date}|${userId}|${fileName.toLowerCase()}`;
        const count = (this.counts.get(key) ?? 0) + 1;
        this.counts.set(key, count);
        const dot = fileName.lastIndexOf('.');
        const baseName = dot > 0 ? fileName.slice(0, dot) : fileName;
        const extension = dot > 0 ? fileName.slice(dot) : '';
        return `${baseName} ${date}${count > 1 ? ` (${count})` : ''}${extension}`;
    }

    /** Removes the counts of days that no user has as the current date. */
    private forgetOldDays(date: string): void {
        const oldest = new Date(Date.parse(date) - KEPT_DAYS_BEFORE * DAY_MS).toISOString().slice(0, 10);
        for (const key of this.counts.keys()) {
            if (key.slice(0, oldest.length) < oldest) {
                this.counts.delete(key);
            }
        }
    }
}

/** The date in the time zone as YYYY-MM-DD, or the UTC date when the time zone is unknown or not valid. */
export function LocalDate(timeZone: string | undefined, now: Date): string {
    if (timeZone) {
        try {
            const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
            const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
            return `${part('year')}-${part('month')}-${part('day')}`;
        } catch {
            // Not a time zone Intl knows: the UTC date is used.
        }
    }
    return now.toISOString().slice(0, 10);
}
