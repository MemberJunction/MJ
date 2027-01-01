/**
 * User Notification writer compliance (source guard — Notifications in Unified Inbox Wave 3)
 *
 * Server code must create `MJ: User Notifications` rows through
 * `NotificationEngine.Instance.SendNotification(...)` (`@memberjunction/notifications`),
 * never via a bare `GetEntityObject('MJ: User Notifications', ...)` or
 * `GetEntityObject<MJUserNotificationEntity>(...)` call.
 *
 * ## Why
 * `NotificationEngine.SendNotification` enforces user delivery preferences, UserPriority
 * live overrides, Brand Kit email wrapping, anti-loop email headers, Teams/Slack external
 * delivery, and source provenance fields (`SourceApplicationID`, `SourceAgentID`,
 * `SourceConversationDetailID`, `SourceInboxMessageID`). Direct writes silently bypass
 * all of those channels, preferences, and provenance invariants.
 *
 * ## Allowed exceptions
 * - `CANONICAL_WRITER_PATHS`: `NotificationEngine.ts` and `shareNotification.ts`
 * - `CLIENT_READ_STATE_TOGGLE_FILES`: reviewed client files performing owner-only read/done
 *   updates on existing notification rows (annotated with `// notification-writer-ok: <reason>`).
 *   Random files CANNOT bypass this guard with a comment unless reviewed into this allowlist.
 * - `KNOWN_LEGACY_WRITER_COUNTS`: frozen ratchet baseline for pre-Wave3 direct writers
 *   (new sites are always forbidden; migrating a file must lower or remove its count).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const PACKAGES_ROOT = path.resolve(__dirname, '..', '..', '..'); // packages/

/** Canonical writers allowed to instantiate `MJ: User Notifications` directly. */
const CANONICAL_WRITER_PATHS: readonly string[] = [
    'Communication/notifications/src/NotificationEngine.ts',
    'MJCoreEntities/src/custom/Permissions/shareNotification.ts',
];

/**
 * Reviewed client files explicitly permitted to load an existing `MJ: User Notifications` row
 * for owner-only read/done state toggles (requires `// notification-writer-ok: <reason>`).
 */
const CLIENT_READ_STATE_TOGGLE_FILES: ReadonlySet<string> = new Set([
    'Angular/Explorer/explorer-core/src/lib/user-notifications/notification-action.helpers.ts',
    'Angular/Generic/inbox-workspace/src/lib/inbox-notification-adapter.ts',
    'MobileApp/src/data/services/inbox.ts',
]);

/**
 * Frozen ratchet baseline of pre-Wave3 direct `MJ: User Notifications` writers.
 * NEVER add new files or increase counts here — route new notifications through NotificationEngine.
 */
const KNOWN_LEGACY_WRITER_COUNTS: Readonly<Record<string, number>> = {
    'AI/Agents/src/RunawayCheckpointManager.ts': 1,
    'AI/PredictiveStudio/Engine/src/monitoring/monitoring-store.ts': 1,
    'AI/PredictiveStudio/Engine/src/registry/publish-notifications.ts': 1,
    'Angular/Explorer/dashboards/src/Home/home-notifications-summary-widget.component.ts': 1,
    'Angular/Generic/notifications/src/lib/notifications.service.ts': 1,
    'BrowserExtension/Host/sidepanel-app/sidepanel-root.component.ts': 1,
    'Communication/inbox-server/src/engine/inbox-background-sync-policy.ts': 1,
    'MJCoreEntitiesServer/src/custom/MetadataOverrideApplierService.ts': 1,
    'Scheduling/engine/src/NotificationManager.ts': 1,
    'Scheduling/engine/src/drivers/UserRoutineDispatcherDriver.ts': 1,
    'Tours/Server/src/services/tour-actions.service.ts': 2,
};

const SKIPPED_PATH_PREFIXES: readonly string[] = [
    'TestingFramework/integration-test-suite/',
    'TestingFramework/testing-integration/',
];

const SKIPPED_DIR_NAMES = new Set(['node_modules', 'dist', 'generated', '__tests__', '__mocks__']);

/**
 * Matches BOTH:
 * 1. `GetEntityObject('MJ: User Notifications', ...)` (string literal, with or without type arg)
 * 2. `GetEntityObject<MJUserNotificationEntity>(...)` (catches constant/variable entity-name indirection)
 */
const USER_NOTIFICATION_GET_ENTITY_OBJECT_PATTERN =
    /GetEntityObject\s*(?:<\s*MJUserNotificationEntity\s*>\s*\(|(?:<[^>()]*>)?\s*\(\s*['"`]MJ: User Notifications['"`])/g;

const ALLOW_COMMENT_PATTERN = /\/\/\s*notification-writer-ok:\s*\S/;

interface Violation {
    file: string;
    line: number;
    content: string;
}

function walkTsFiles(dir: string, out: string[]): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
        throw new Error(`NotificationWriterCompliance: cannot read directory ${dir}: ${(e as Error).message}`);
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!SKIPPED_DIR_NAMES.has(entry.name)) {
                walkTsFiles(full, out);
            }
        } else if (
            entry.isFile() &&
            full.endsWith('.ts') &&
            !full.endsWith('.d.ts') &&
            !full.endsWith('.test.ts') &&
            !full.endsWith('.spec.ts')
        ) {
            out.push(full);
        }
    }
}

function blankOutComments(content: string): string {
    const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');
    return content.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/^[ \t]*\/\/.*$/gm, blank);
}

/** Finds bare `MJ: User Notifications` `GetEntityObject` calls in one file's source text. */
export function FindNotificationWriterViolations(relPath: string, content: string): Violation[] {
    if (
        CANONICAL_WRITER_PATHS.includes(relPath) ||
        SKIPPED_PATH_PREFIXES.some((p) => relPath.startsWith(p))
    ) {
        return [];
    }
    const lines = content.split(/\r?\n/);
    const violations: Violation[] = [];
    const allowlistedForComment = CLIENT_READ_STATE_TOGGLE_FILES.has(relPath);
    for (const match of blankOutComments(content).matchAll(USER_NOTIFICATION_GET_ENTITY_OBJECT_PATTERN)) {
        const lineIndex = content.slice(0, match.index).split(/\r?\n/).length - 1;
        const line = lines[lineIndex] ?? '';
        const prevLine = lineIndex > 0 ? lines[lineIndex - 1] : '';
        if (allowlistedForComment && (ALLOW_COMMENT_PATTERN.test(line) || ALLOW_COMMENT_PATTERN.test(prevLine))) {
            continue;
        }
        violations.push({ file: `packages/${relPath}`, line: lineIndex + 1, content: line.trim() });
    }
    return violations;
}

describe('User Notification writer compliance (Unified Inbox Wave 3)', () => {
    it('forbids new GetEntityObject("MJ: User Notifications") writes outside NotificationEngine and ratchets legacy sites', () => {
        const files: string[] = [];
        walkTsFiles(PACKAGES_ROOT, files);
        expect(files.length).toBeGreaterThan(100);
        for (const canonical of CANONICAL_WRITER_PATHS) {
            expect(
                fs.existsSync(path.join(PACKAGES_ROOT, canonical)),
                `${canonical} was moved; update CANONICAL_WRITER_PATHS`,
            ).toBe(true);
        }

        const countsByFile = new Map<string, Violation[]>();
        for (const full of files) {
            const rel = path.relative(PACKAGES_ROOT, full).replace(/\\/g, '/');
            const found = FindNotificationWriterViolations(rel, fs.readFileSync(full, 'utf8'));
            if (found.length > 0) {
                countsByFile.set(rel, found);
            }
        }

        const grown: Violation[] = [];
        for (const [rel, found] of countsByFile.entries()) {
            const allowed = KNOWN_LEGACY_WRITER_COUNTS[rel] ?? 0;
            if (found.length > allowed) {
                grown.push(...found.slice(allowed));
            }
        }

        const stale: string[] = [];
        for (const [rel, allowed] of Object.entries(KNOWN_LEGACY_WRITER_COUNTS)) {
            const actual = countsByFile.get(rel)?.length ?? 0;
            if (actual < allowed) {
                stale.push(`  packages/${rel}: baseline=${allowed}, actual=${actual} (ratchet down!)`);
            }
        }

        if (grown.length > 0 || stale.length > 0) {
            const parts: string[] = [];
            if (grown.length > 0) {
                parts.push(
                    `Found ${grown.length} new unapproved GetEntityObject('MJ: User Notifications', …) call(s).\n` +
                        `Route notification creation through NotificationEngine.Instance.SendNotification(...) ` +
                        `(@memberjunction/notifications).\n` +
                        grown.map((v) => `  ${v.file}:${v.line}\n    ${v.content}`).join('\n'),
                );
            }
            if (stale.length > 0) {
                parts.push(
                    `Stale KNOWN_LEGACY_WRITER_COUNTS entries — update the ratchet in NotificationWriterCompliance.test.ts:\n` +
                        stale.join('\n'),
                );
            }
            throw new Error(parts.join('\n\n'));
        }
    });

    it('detects literal and constant-indirected calls and blocks arbitrary comment bypasses outside allowlisted client toggle files', () => {
        const rawLiteral = `const n = await md.GetEntityObject<MJUserNotificationEntity>('MJ: User Notifications', user);`;
        const rawConst = `const n = await md.GetEntityObject<MJUserNotificationEntity>(ENTITY_CONST, user);`;
        expect(FindNotificationWriterViolations('MyPkg/src/foo.ts', rawLiteral)).toHaveLength(1);
        expect(FindNotificationWriterViolations('MyPkg/src/foo.ts', rawConst)).toHaveLength(1);
        expect(FindNotificationWriterViolations(CANONICAL_WRITER_PATHS[0], rawLiteral)).toHaveLength(0);
        expect(FindNotificationWriterViolations(CANONICAL_WRITER_PATHS[1], rawLiteral)).toHaveLength(0);

        // Unreviewed file cannot bypass via comment
        const unreviewedComment = `// notification-writer-ok: attempting bypass\n${rawLiteral}`;
        expect(FindNotificationWriterViolations('MyPkg/src/foo.ts', unreviewedComment)).toHaveLength(1);

        // Reviewed client read-state toggle file is permitted when annotated
        const reviewedClientFile = 'Angular/Generic/inbox-workspace/src/lib/inbox-notification-adapter.ts';
        expect(FindNotificationWriterViolations(reviewedClientFile, unreviewedComment)).toHaveLength(0);

        const inComment = `// md.GetEntityObject('MJ: User Notifications', user)`;
        expect(FindNotificationWriterViolations('MyPkg/src/foo.ts', inComment)).toHaveLength(0);
    });
});
