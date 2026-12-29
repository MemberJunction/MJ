/**
 * Wave 1 review round 4 (findings 72 and 73): automated memory maintenance never retires an
 * adapter-approved canonical note, by structure.
 *
 * - `RetireAgentNoteAsync` is the one function that moves a note to `Archived` / `Revoked`: it loads
 *   the row, checks the LOADED row with the adapter, then changes the status and saves.
 * - A source scan fails if any other code in `packages/AI/Agents/src` assigns one of those statuses
 *   to a note.
 * - Every routed path (stale-reference pruning, consolidation, decay, the cleanup agent's expiry and
 *   retention passes) is exercised with a candidate that looks retirable while the stored row is an
 *   approved canonical note, plus a positive control that the same path does retire a plain note.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, RunView, RunViewParams, IMetadataProvider, BaseEntity } from '@memberjunction/core';
import { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { MemoryManagerAgent } from '../memory-manager-agent';
import { MemoryCleanupAgent } from '../memory-cleanup-agent';
import { APPROVED_CANONICAL_RETIREMENT_REASON, RetireAgentNoteAsync } from '../canonical-note-protection';
import { AGENT_ID, USER_ID, NOTE_ENTITY_INFO, TestMetadataProvider, makeNoteEntity, makeRunViewResult, makeUser } from './helpers/memory-note-test-fixtures';

const contextUser = makeUser();

/** A provider whose `GetEntityObject` hands out the given entities in call order. */
function queuedProvider(entities: BaseEntity[]): TestMetadataProvider {
    const queue = [...entities];
    return new TestMetadataProvider(async () => {
        const next = queue.shift();
        if (!next) throw new Error('queuedProvider: no entity left for GetEntityObject');
        return next;
    });
}

/** Stubs `Load` (row found, data as constructed) and `Save` on a note; returns the save spy. */
function stubPersistence(note: MJAIAgentNoteEntity, saveResult = true) {
    vi.spyOn(note, 'Load').mockResolvedValue(true);
    return vi.spyOn(note, 'Save').mockResolvedValue(saveResult);
}

/** An approved canonical note as stored, plus a non-canonical copy of the same ID (a stale cache or read). */
function approvedStoredWithPlainCopy(id: string) {
    const stored = makeNoteEntity(id, { UserID: USER_ID, IsCanonical: true });
    const copy = makeNoteEntity(id, { UserID: USER_ID });
    return { stored, copy };
}

afterEach(() => {
    vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------
// The one retire function
// ---------------------------------------------------------------------------------------------

describe('RetireAgentNoteAsync (finding 72)', () => {
    const NOTE_ID = 'cccccccc-0000-4000-8000-000000000721';

    it('leaves an approved canonical note unchanged and reports why', async () => {
        const stored = makeNoteEntity(NOTE_ID, { UserID: USER_ID, IsCanonical: true });
        const saveSpy = stubPersistence(stored);
        const annotate = vi.fn();

        const result = await RetireAgentNoteAsync({
            NoteID: NOTE_ID, Status: 'Archived', Actor: 'test', Annotate: annotate,
            MetadataProvider: queuedProvider([stored]), ContextUser: contextUser,
        });

        expect(result.Outcome).toBe('ApprovedCanonical');
        expect(result.Reason).toBe(APPROVED_CANONICAL_RETIREMENT_REASON);
        expect(annotate).not.toHaveBeenCalled();
        expect(saveSpy).not.toHaveBeenCalled();
        expect(stored.Status).toBe('Active');
    });

    it('judges the row it loads, not the caller: a row that loads approved is kept even when the ID came from a plain copy', async () => {
        const { stored, copy } = approvedStoredWithPlainCopy(NOTE_ID);
        const saveSpy = stubPersistence(stored);
        const copySave = vi.spyOn(copy, 'Save').mockResolvedValue(true);

        const result = await RetireAgentNoteAsync({
            NoteID: copy.ID, Status: 'Revoked', Actor: 'test',
            MetadataProvider: queuedProvider([stored]), ContextUser: contextUser,
        });

        expect(result.Outcome).toBe('ApprovedCanonical');
        expect(saveSpy).not.toHaveBeenCalled();
        expect(copySave).not.toHaveBeenCalled();
    });

    it('retires a plain note: annotates, sets the status, saves', async () => {
        const stored = makeNoteEntity(NOTE_ID, { UserID: USER_ID });
        const saveSpy = stubPersistence(stored);

        const result = await RetireAgentNoteAsync({
            NoteID: NOTE_ID, Status: 'Revoked', Actor: 'test',
            Annotate: (loaded) => { loaded.Comments = 'why'; },
            MetadataProvider: queuedProvider([stored]), ContextUser: contextUser,
        });

        expect(result.Outcome).toBe('Retired');
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(stored.Status).toBe('Revoked');
        expect(stored.Comments).toBe('why');
    });

    it('refuses when the caller rule refuses the loaded row', async () => {
        const stored = makeNoteEntity(NOTE_ID, { UserID: USER_ID, ProtectionTier: 'Protected' });
        const saveSpy = stubPersistence(stored);

        const result = await RetireAgentNoteAsync({
            NoteID: NOTE_ID, Status: 'Revoked', Actor: 'test',
            RefuseReason: (loaded) => (loaded.ProtectionTier === 'Protected' ? 'Protected' : null),
            MetadataProvider: queuedProvider([stored]), ContextUser: contextUser,
        });

        expect(result).toMatchObject({ Outcome: 'Refused', Reason: 'Protected' });
        expect(saveSpy).not.toHaveBeenCalled();
        expect(stored.Status).toBe('Active');
    });

    it('fails closed when the load throws, and reports a missing row as not found', async () => {
        const throwing = makeNoteEntity(NOTE_ID, { UserID: USER_ID });
        vi.spyOn(throwing, 'Load').mockRejectedValue(new Error('connection lost'));
        const throwingSave = vi.spyOn(throwing, 'Save').mockResolvedValue(true);
        const missing = makeNoteEntity(NOTE_ID, { UserID: USER_ID });
        vi.spyOn(missing, 'Load').mockResolvedValue(false);
        const missingSave = vi.spyOn(missing, 'Save').mockResolvedValue(true);

        const failed = await RetireAgentNoteAsync({ NoteID: NOTE_ID, Status: 'Archived', Actor: 'test', MetadataProvider: queuedProvider([throwing]), ContextUser: contextUser });
        const notFound = await RetireAgentNoteAsync({ NoteID: NOTE_ID, Status: 'Archived', Actor: 'test', MetadataProvider: queuedProvider([missing]), ContextUser: contextUser });

        expect(failed.Outcome).toBe('CheckFailed');
        expect(failed.Reason).toContain('connection lost');
        expect(notFound.Outcome).toBe('NotFound');
        expect(throwingSave).not.toHaveBeenCalled();
        expect(missingSave).not.toHaveBeenCalled();
    });

    it('reports a save that returns false', async () => {
        const stored = makeNoteEntity(NOTE_ID, { UserID: USER_ID });
        stubPersistence(stored, false);
        const result = await RetireAgentNoteAsync({ NoteID: NOTE_ID, Status: 'Archived', Actor: 'test', MetadataProvider: queuedProvider([stored]), ContextUser: contextUser });
        expect(result.Outcome).toBe('SaveFailed');
    });

    it('fails closed when the loading user may not read a field the adapter reads (an approved note would load looking unapproved)', async () => {
        // Real BaseEntity field security: the entity says FLS applies and the user is denied CanonApprovedAt,
        // so hydration leaves that field not-loaded and empty, exactly as a restricted user's Load would.
        const restrictedInfo = new EntityInfo({ ...NOTE_ENTITY_INFO, Name: 'MJ: AI Agent Notes', Fields: NOTE_ENTITY_INFO.Fields.map((f) => ({ ...f })) });
        vi.spyOn(restrictedInfo, 'FieldLevelSecurityApplies', 'get').mockReturnValue(true);
        vi.spyOn(restrictedInfo, 'GetDeniedReadFields').mockReturnValue(new Set(['canonapprovedat']));
        const stored = new MJAIAgentNoteEntity(restrictedInfo);
        stored.ContextCurrentUser = contextUser;
        stored.LoadFromData({
            ID: NOTE_ID, AgentID: AGENT_ID, UserID: USER_ID, Note: 'approved rule', Type: 'Preference', Status: 'Active',
            IsCanonical: true, CanonApprovedByUserID: USER_ID, CanonApprovedAt: new Date('2026-11-01T00:00:00Z'), ProtectionTier: 'Standard',
        });
        expect(stored.IsFieldReadableByActiveUser('CanonApprovedAt')).toBe(false);
        const saveSpy = stubPersistence(stored);

        const result = await RetireAgentNoteAsync({ NoteID: NOTE_ID, Status: 'Archived', Actor: 'test', MetadataProvider: queuedProvider([stored]), ContextUser: contextUser });

        expect(result.Outcome).toBe('CheckFailed');
        // The explicit readability check answers first; without it the typed getter's FieldSecurityError is caught as CheckFailed too.
        expect(result.Reason).toContain('cannot read CanonApprovedAt');
        expect(saveSpy).not.toHaveBeenCalled();
        expect(stored.Status).toBe('Active');
    });
});

// ---------------------------------------------------------------------------------------------
// Source scan: nothing else in the package retires a note
// ---------------------------------------------------------------------------------------------

interface RetirementAssignment {
    File: string;
    Line: number;
    Text: string;
}

const RETIRED_STATUSES = new Set(['Archived', 'Revoked']);

function unwrapExpression(node: ts.Expression): ts.Expression {
    let current = node;
    while (ts.isAsExpression(current) || ts.isParenthesizedExpression(current) || ts.isTypeAssertionExpression(current) || ts.isSatisfiesExpression(current)) {
        current = current.expression;
    }
    return current;
}

function retiredStatusLiteral(node: ts.Expression | undefined): boolean {
    if (!node) return false;
    const inner = unwrapExpression(node);
    return (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) && RETIRED_STATUSES.has(inner.text);
}

function isStatusTarget(node: ts.Expression): ts.Expression | null {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'Status') return node.expression;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === 'Status') return node.expression;
    return null;
}

function enclosingFunctionText(node: ts.Node, source: ts.SourceFile): string {
    let current: ts.Node | undefined = node.parent;
    while (current && !ts.isFunctionLike(current)) current = current.parent;
    return (current ?? source).getText(source);
}

/** True when the receiver is declared in its function as an `MJ: AI Agent Examples` entity (examples have their own lifecycle). */
function isExampleEntityReceiver(receiver: ts.Expression, node: ts.Node, source: ts.SourceFile): boolean {
    if (!ts.isIdentifier(receiver)) return false;
    const name = receiver.text;
    const scope = enclosingFunctionText(node, source);
    const declaredAsExample = new RegExp(`\\b${name}\\s*:\\s*MJAIAgentExampleEntity\\b|\\b${name}\\s*=\\s*await[^;]*GetEntityObject<MJAIAgentExampleEntity>`);
    return declaredAsExample.test(scope);
}

/** True for `Status: 'Archived'` written as a parameter of `RetireAgentNoteAsync({ ... })` itself. */
function isRetireCallArgument(node: ts.PropertyAssignment): boolean {
    const literal = node.parent;
    const call = literal?.parent;
    return ts.isObjectLiteralExpression(literal) && call !== undefined && ts.isCallExpression(call)
        && ts.isIdentifier(call.expression) && call.expression.text === 'RetireAgentNoteAsync';
}

/** Every place in `sourceText` that assigns `Archived`/`Revoked` to something that is not an example entity. */
function FindNoteRetirementAssignments(fileName: string, sourceText: string): RetirementAssignment[] {
    const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true);
    const found: RetirementAssignment[] = [];
    const record = (node: ts.Node) => {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        found.push({ File: fileName, Line: line + 1, Text: node.getText(source) });
    };
    const visit = (node: ts.Node) => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && retiredStatusLiteral(node.right)) {
            const receiver = isStatusTarget(node.left);
            if (receiver && !isExampleEntityReceiver(receiver, node, source)) record(node);
        } else if (ts.isPropertyAssignment(node) && node.name.getText(source).replace(/['"]/g, '') === 'Status' && retiredStatusLiteral(node.initializer) && !isRetireCallArgument(node)) {
            record(node);
        } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'Set') {
            const [field, value] = node.arguments;
            if (field && ts.isStringLiteral(field) && field.text === 'Status' && retiredStatusLiteral(value)) record(node);
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

function listPackageSourceFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
            files.push(...listPackageSourceFiles(full));
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !entry.name.endsWith('.spec.ts') && !entry.name.endsWith('.d.ts')) {
            files.push(full);
        }
    }
    return files;
}

describe('Source guard: only RetireAgentNoteAsync retires a note (finding 72)', () => {
    const SRC_DIR = path.resolve(__dirname, '..');

    it('the scanner catches the shapes it guards against and lets example entities through', () => {
        const flagged = FindNoteRetirementAssignments('sample.ts', `
            async function a(md) { const n = await md.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes'); n.Status = 'Archived'; }
            function b(note: MJAIAgentNoteEntity) { note.Status = 'Revoked' as 'Active' | 'Revoked'; }
            function c(note) { note['Status'] = 'Archived'; note.Set('Status', 'Revoked'); }
            const d = { Status: 'Archived' };
        `);
        expect(flagged).toHaveLength(5);

        const allowed = FindNoteRetirementAssignments('sample.ts', `
            async function e(md) { const ex = await md.GetEntityObject<MJAIAgentExampleEntity>('MJ: AI Agent Examples'); ex.Status = 'Archived'; }
            function f(example: MJAIAgentExampleEntity) { example.Status = 'Archived' as 'Active'; }
            function g(note) { note.Status = 'Active'; }
            async function h() { await RetireAgentNoteAsync({ NoteID: 'x', Status: 'Archived' }); }
        `);
        expect(allowed).toEqual([]);
    });

    it('no code in packages/AI/Agents/src outside the retire function assigns Archived or Revoked to a note', () => {
        const files = listPackageSourceFiles(SRC_DIR);
        expect(files.length).toBeGreaterThan(50);
        expect(files.some((f) => f.endsWith('memory-manager-agent.ts'))).toBe(true);

        const offenders = files.flatMap((file) => FindNoteRetirementAssignments(path.relative(SRC_DIR, file), fs.readFileSync(file, 'utf8')));
        expect(offenders).toEqual([]);
    });
});

// ---------------------------------------------------------------------------------------------
// Memory Manager paths
// ---------------------------------------------------------------------------------------------

class RetirementHarness extends MemoryManagerAgent {
    public TestProvider: IMetadataProvider | null = null;

    protected override get ProviderToUse(): IMetadataProvider {
        return this.TestProvider ?? super.ProviderToUse;
    }

    public InvokeArchiveOrphanedNote(noteId: string, md: IMetadataProvider) {
        return this.archiveOrphanedNote(noteId, ['source conversation no longer exists'], md, contextUser);
    }

    public InvokeRevokeSourceNotes(cluster: MJAIAgentNoteEntity[], newNoteId: string, md: IMetadataProvider) {
        return this.revokeSourceNotes(cluster, newNoteId, 'merged', md, contextUser);
    }

    /** Decays a long-unused, low-importance candidate whose score lands below the archival floor. */
    public async InvokeDecayOneNote(noteId: string, md: IMetadataProvider) {
        const result = { notesDecayed: 0, notesArchived: 0 };
        const stats = { decayFactors: [], protectedPreserved: 0, ephemeralAccelerated: 0 };
        const candidate = {
            ID: noteId,
            ImportanceScore: 0.4,
            ProtectionTier: 'Standard',
            LastAccessedAt: new Date('2020-01-01T00:00:00Z'),
            __mj_CreatedAt: new Date('2020-01-01T00:00:00Z'),
            AccessCount: 0,
            AgentID: AGENT_ID,
        };
        await this.decayOneNote(candidate, new Set([AGENT_ID.toLowerCase()]), md, contextUser, result, stats);
        return result;
    }
}

describe('Memory Manager retirement paths re-check the loaded row (finding 72)', () => {
    it('stale-reference pruning does not archive a note that loads as approved canonical, and archives a plain one', async () => {
        const agent = new RetirementHarness();
        const canonical = makeNoteEntity('cccccccc-0000-4000-8000-000000000731', { UserID: USER_ID, IsCanonical: true });
        const canonicalSave = stubPersistence(canonical);
        const plain = makeNoteEntity('cccccccc-0000-4000-8000-000000000732', { UserID: USER_ID });
        stubPersistence(plain);

        expect(await agent.InvokeArchiveOrphanedNote(canonical.ID, queuedProvider([canonical]))).toBe(false);
        expect(canonicalSave).not.toHaveBeenCalled();
        expect(canonical.Status).toBe('Active');

        expect(await agent.InvokeArchiveOrphanedNote(plain.ID, queuedProvider([plain]))).toBe(true);
        expect(plain.Status).toBe('Archived');
        expect(plain.Comments).toContain('stale reference pruning');
    });

    it('consolidation revokes the plain sources and keeps a source whose stored row is approved canonical', async () => {
        const agent = new RetirementHarness();
        const { stored, copy } = approvedStoredWithPlainCopy('cccccccc-0000-4000-8000-000000000733');
        const storedSave = stubPersistence(stored);
        const plain = makeNoteEntity('cccccccc-0000-4000-8000-000000000734', { UserID: USER_ID });
        stubPersistence(plain);
        const newNoteId = 'cccccccc-0000-4000-8000-000000000735';

        const revoked = await agent.InvokeRevokeSourceNotes([copy, plain], newNoteId, queuedProvider([stored, plain]));

        expect(revoked).toBe(1);
        expect(storedSave).not.toHaveBeenCalled();
        expect(stored.Status).toBe('Active');
        expect(plain.Status).toBe('Revoked');
        expect(plain.ConsolidatedIntoNoteID).toBe(newNoteId);
    });

    it('decay does not archive a note that loads as approved canonical, and archives a plain one below the floor', async () => {
        const agent = new RetirementHarness();
        const canonical = makeNoteEntity('cccccccc-0000-4000-8000-000000000736', { UserID: USER_ID, IsCanonical: true });
        const canonicalSave = stubPersistence(canonical);
        const plain = makeNoteEntity('cccccccc-0000-4000-8000-000000000737', { UserID: USER_ID });
        stubPersistence(plain);

        const kept = await agent.InvokeDecayOneNote(canonical.ID, queuedProvider([canonical]));
        expect(kept.notesArchived).toBe(0);
        expect(canonicalSave).not.toHaveBeenCalled();
        expect(canonical.Status).toBe('Active');

        const archived = await agent.InvokeDecayOneNote(plain.ID, queuedProvider([plain]));
        expect(archived.notesArchived).toBe(1);
        expect(plain.Status).toBe('Archived');
    });
});

// ---------------------------------------------------------------------------------------------
// Cleanup agent (finding 73): through archiveExpiredItems / archiveStaleItems
// ---------------------------------------------------------------------------------------------

function emptyCleanupResult() {
    const errors: string[] = [];
    return { notesArchived: 0, examplesArchived: 0, notesExpired: 0, examplesExpired: 0, errors };
}

type CleanupCounts = ReturnType<typeof emptyCleanupResult>;

class CleanupHarness extends MemoryCleanupAgent {
    public TestProvider: IMetadataProvider | null = null;

    protected override get ProviderToUse(): IMetadataProvider {
        return this.TestProvider ?? super.ProviderToUse;
    }

    public async InvokeArchiveExpiredItems() {
        const result = emptyCleanupResult();
        await this.archiveExpiredItems(result, contextUser);
        return result;
    }

    public async InvokeArchiveStaleItems() {
        const result = emptyCleanupResult();
        await this.archiveStaleItems(result, contextUser);
        return result;
    }
}

const AGENT_ENTITY_INFO = new EntityInfo({
    Name: 'MJ: AI Agents',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { Name: 'Name', Type: 'nvarchar' },
        { Name: 'Status', Type: 'nvarchar' },
    ],
});

function makeActiveAgent(): MJAIAgentEntityExtended {
    const agent = new MJAIAgentEntityExtended(AGENT_ENTITY_INFO);
    agent.LoadFromData({ ID: AGENT_ID, Name: 'Cleanup Test Agent', Status: 'Active' });
    return agent;
}

/** Notes query returns `readRows`; example queries return nothing. Returns the spy so tests can assert the read ran. */
function mockCleanupReads(readRows: MJAIAgentNoteEntity[]) {
    return vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
        const rows: MJAIAgentNoteEntity[] = params.EntityName === 'MJ: AI Agent Notes' ? readRows : [];
        return makeRunViewResult(rows);
    });
}

function mockOneAutoArchiveAgent() {
    vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([makeActiveAgent()]);
    vi.spyOn(AIEngine.Instance, 'ResolveEffectiveAgentProperties').mockImplementation(() => {
        throw new Error('AIEngine not configured in this unit test; the agent falls back to its own fields');
    });
}

describe('MemoryCleanupAgent never archives an approved canonical note (finding 73)', () => {
    const cases: Array<{ Name: string; Run: (agent: CleanupHarness) => Promise<CleanupCounts>; Count: (r: CleanupCounts) => number; Arrange: () => void }> = [
        { Name: 'archiveExpiredItems', Run: (a) => a.InvokeArchiveExpiredItems(), Count: (r) => r.notesExpired, Arrange: () => undefined },
        { Name: 'archiveStaleItems', Run: (a) => a.InvokeArchiveStaleItems(), Count: (r) => r.notesArchived, Arrange: mockOneAutoArchiveAgent },
    ];

    for (const c of cases) {
        it(`${c.Name}: a read that returns an approved canonical note saves nothing`, async () => {
            c.Arrange();
            const approved = makeNoteEntity('cccccccc-0000-4000-8000-000000000741', { UserID: USER_ID, IsCanonical: true });
            const saveSpy = stubPersistence(approved);
            const readSpy = mockCleanupReads([approved]);
            const agent = new CleanupHarness();
            agent.TestProvider = new TestMetadataProvider(async () => approved);

            const result = await c.Run(agent);

            expect(readSpy).toHaveBeenCalled();
            expect(saveSpy).not.toHaveBeenCalled();
            expect(approved.Status).toBe('Active');
            expect(c.Count(result)).toBe(0);
        });

        it(`${c.Name}: a plain read whose stored row is approved canonical saves nothing`, async () => {
            c.Arrange();
            const { stored, copy } = approvedStoredWithPlainCopy('cccccccc-0000-4000-8000-000000000742');
            const storedSave = stubPersistence(stored);
            const copySave = vi.spyOn(copy, 'Save').mockResolvedValue(true);
            mockCleanupReads([copy]);
            const agent = new CleanupHarness();
            agent.TestProvider = queuedProvider([stored]);

            const result = await c.Run(agent);

            expect(storedSave).not.toHaveBeenCalled();
            expect(copySave).not.toHaveBeenCalled();
            expect(stored.Status).toBe('Active');
            expect(c.Count(result)).toBe(0);
        });

        it(`${c.Name}: positive control — a plain note is archived`, async () => {
            c.Arrange();
            const plain = makeNoteEntity('cccccccc-0000-4000-8000-000000000743', { UserID: USER_ID });
            const saveSpy = stubPersistence(plain);
            mockCleanupReads([plain]);
            const agent = new CleanupHarness();
            agent.TestProvider = new TestMetadataProvider(async () => plain);

            const result = await c.Run(agent);

            expect(saveSpy).toHaveBeenCalledTimes(1);
            expect(plain.Status).toBe('Archived');
            expect(c.Count(result)).toBe(1);
        });
    }

    it('the candidate queries keep approved canonical notes out before the row cap', async () => {
        mockOneAutoArchiveAgent();
        const readSpy = mockCleanupReads([]);
        const agent = new CleanupHarness();
        agent.TestProvider = new TestMetadataProvider(async () => makeNoteEntity('cccccccc-0000-4000-8000-000000000744'));

        await agent.InvokeArchiveExpiredItems();
        await agent.InvokeArchiveStaleItems();

        const noteFilters = readSpy.mock.calls
            .map(([params]) => params)
            .filter((params) => params.EntityName === 'MJ: AI Agent Notes')
            .map((params) => params.ExtraFilter ?? '');
        expect(noteFilters).toHaveLength(2);
        for (const filter of noteFilters) {
            expect(filter).toContain('NOT (IsCanonical = 1 AND CanonApprovedByUserID IS NOT NULL AND CanonApprovedAt IS NOT NULL)');
        }
    });
});
