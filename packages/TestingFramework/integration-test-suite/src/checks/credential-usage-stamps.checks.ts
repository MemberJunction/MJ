/**
 * credential-usage-stamps.checks.ts — the 'credential-usage-stamps' bundle (IT243, #7920, server
 * transport, mutating): `CredentialEngine` records `LastUsedAt` / `LastValidatedAt` for every
 * reader, not only for readers who may edit credentials.
 *
 * The stock `UI` role may not update `MJ: Credentials`, and the engine serves it credentials from a
 * cache the server loaded. The engine used to save the timestamp as the calling user, so it was
 * refused for such a caller: the column went stale and every use logged the caller's name and
 * email. A unit test with a mocked `Save()` cannot see that, because the refusal comes from the role
 * rows in the database.
 *
 * The caller here is the seeded role-less user, given the UI role in memory only, so no user or role
 * row is written. It must not be the harness user: under `mj test` that is the MJ system user, the same
 * identity the engine writes as, and CUS5 could not tell the two apart. Teardown deletes the fixture
 * credential and the audit rows the reads wrote.
 */
import { CompositeKey, RunView, UserInfo, UserRoleInfo, WellKnownUserSource, type BaseEntity } from '@memberjunction/core';
import type { MJCredentialEntity, MJCredentialTypeEntity } from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry, Settle, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { NOGRANT_EMAIL } from './runquery-cache.checks';
import { EncryptionUnavailableReason, MUTATION_TIER_OFF_REASON, MutationTierOn } from './fixture-gates';

const BUNDLE = 'credential-usage-stamps';
const ENTITY = 'MJ: Credentials';
/** The stamp is fire-and-forget; this is how long a check waits for it to land. */
const STAMP_DEADLINE_MS = 5_000;
const STAMP_POLL_MS = 50;
/** Long enough for a second, unwanted stamp to land after the first. */
const EXTRA_STAMP_SETTLE_MS = 500;
/** Reads made inside one throttle interval. */
const REPEATED_READS = 5;
/** Rounds of "a stamp and a key rotation at the same time". */
const ROTATION_ROUNDS = 5;

type StampColumn = 'LastUsedAt' | 'LastValidatedAt';

interface StampFixture {
    CredentialID: string;
    CredentialTypeID: string;
    /** A user who gets credentials through the engine and may not edit them. */
    Reader: UserInfo;
    /** The engine's interval before this bundle changed it. */
    IntervalMs: number;
}

let fixture: StampFixture | undefined;
let skipReason: string | undefined;

function fx(): StampFixture {
    if (skipReason) {
        SkipCheck(skipReason);
    }
    Assert(fixture != null, `${BUNDLE} fixture missing (bundle Setup did not run)`);
    return fixture!;
}

/** The seeded role-less user, holding only the UI role: the stock caller who uses credentials and may not edit them. */
async function uiOnlyUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const ui = ctx.Provider.Roles.find(r => r.Name?.trim().toLowerCase() === 'ui');
    Assert(ui != null, "the 'UI' role is required to act as a restricted caller and was not found");
    const found = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string; Name: string; Email: string }>({
        EntityName: 'MJ: Users', ExtraFilter: `Email='${EscapeSQLString(NOGRANT_EMAIL)}'`, Fields: ['ID', 'Name', 'Email'], ResultType: 'simple',
    }, ctx.User);
    Assert(found.Success && found.Results.length === 1, `the seeded user ${NOGRANT_EMAIL} was not found; push metadata-optional/integration-test: ${found.ErrorMessage}`);
    const row = found.Results[0];
    const user = new UserInfo(ctx.Provider, {
        ID: row.ID, Name: row.Name, Email: row.Email, Type: 'User', IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: row.ID, RoleID: ui!.ID })],
    });
    Assert(!WellKnownUserSource.Instance.IsSystemUser(user), 'fixture invalid: the restricted caller is the MJ system user');
    Assert(!ctx.Provider.EntityByName(ENTITY)!.GetUserPermisions(user).CanUpdate, `fixture invalid: the UI role may update ${ENTITY}`);
    return user;
}

/** The credential as stored, bypassing every cache. */
async function stored(ctx: IntegrationCheckContext): Promise<{ LastUsedAt: Date | null; LastValidatedAt: Date | null; Values: string }> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ LastUsedAt: Date | null; LastValidatedAt: Date | null; Values: string }>({
        EntityName: ENTITY, ExtraFilter: `ID='${fx().CredentialID}'`,
        Fields: ['ID', 'LastUsedAt', 'LastValidatedAt', 'Values'], ResultType: 'simple', BypassCache: true,
    }, ctx.User);
    Assert(result.Success && result.Results.length === 1, `the fixture credential did not read back: ${result.ErrorMessage}`);
    return result.Results[0];
}

/** Waits until `column` is later than `after` (or set at all), and returns whether it got there. */
async function stampLands(ctx: IntegrationCheckContext, column: StampColumn, after: Date | null): Promise<boolean> {
    const deadline = Date.now() + STAMP_DEADLINE_MS;
    while (Date.now() < deadline) {
        const value = (await stored(ctx))[column];
        if (value != null && (after == null || new Date(value).getTime() > new Date(after).getTime())) {
            return true;
        }
        await new Promise(resolve => setTimeout(resolve, STAMP_POLL_MS));
    }
    return false;
}

/** IDs of the rows of `entityName` that match `filter`, read past every cache. */
async function idsWhere(ctx: IntegrationCheckContext, entityName: string, filter: string): Promise<string[]> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>({
        EntityName: entityName, ExtraFilter: filter, Fields: ['ID'], ResultType: 'simple', BypassCache: true,
    }, ctx.User);
    Assert(rows.Success, `reading ${entityName} failed: ${rows.ErrorMessage}`);
    return rows.Results.map(r => r.ID);
}

/** How many times the fixture credential has been updated, from its change history. */
async function updateCount(ctx: IntegrationCheckContext): Promise<number> {
    return (await idsWhere(ctx, 'MJ: Record Changes', `RecordID LIKE '%${fx().CredentialID}%' AND Type='Update'`)).length;
}

/** Deletes one row. Logs a failure instead of throwing, so one refused delete does not stop the cleanup. */
async function deleteRow(ctx: IntegrationCheckContext, entityName: string, id: string): Promise<void> {
    try {
        const row = await ctx.Provider.GetEntityObject<BaseEntity>(entityName, ctx.User);
        if (await row.InnerLoad(CompositeKey.FromID(id)) && !await row.Delete()) { // first-pk-ok: only 'MJ: Credentials' and 'MJ: Audit Logs'
            console.error(`[${BUNDLE}] could not delete ${entityName} ${id}: ${row.LatestResult?.CompleteMessage}`);
        }
    } catch (e) {
        console.error(`[${BUNDLE}] deleting ${entityName} ${id} threw:`, e);
    }
}

/** Runs `fn` and returns what LogError wrote to the console meanwhile. */
async function errorsDuring(fn: () => Promise<void>): Promise<string[]> {
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
    try {
        await fn();
    } finally {
        console.error = original;
    }
    return logged.filter(line => /credential|permission/i.test(line));
}

async function setValuesDirectly(ctx: IntegrationCheckContext, apiKey: string): Promise<void> {
    const row = await ctx.Provider.GetEntityObject<MJCredentialEntity>(ENTITY, ctx.User);
    Assert(await row.Load(fx().CredentialID), 'the fixture credential did not load');
    row.Values = JSON.stringify({ apiKey });
    Assert(await row.Save(), `rotating the key failed: ${row.LatestResult?.CompleteMessage}`);
}

async function credentialType(ctx: IntegrationCheckContext): Promise<MJCredentialTypeEntity> {
    const type = CredentialEngine.Instance.CredentialTypes.find(t => t.Name === 'API Key');
    Assert(type != null, "the 'API Key' credential type is not seeded");
    return type!;
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext) => {
        if (!MutationTierOn(ctx)) {
            skipReason = MUTATION_TIER_OFF_REASON;
            return;
        }
        const engine = CredentialEngine.Instance;
        await engine.Config(false, ctx.User);
        const type = await credentialType(ctx);
        const reader = await uiOnlyUser(ctx); // before the save, so a missing user leaves no credential behind
        const row = await ctx.Provider.GetEntityObject<MJCredentialEntity>(ENTITY, ctx.User);
        row.NewRecord();
        row.CredentialTypeID = type.ID;
        row.Name = `it243-credential-${Date.now()}`;
        row.Values = JSON.stringify({ apiKey: 'it243-original' });
        if (!await row.Save()) {
            const message = row.LatestResult?.CompleteMessage ?? '';
            skipReason = EncryptionUnavailableReason(message);
            Assert(skipReason != null, `fixture create failed: ${message}`);
            return;
        }
        fixture = { CredentialID: row.ID, CredentialTypeID: type.ID, Reader: reader, IntervalMs: engine.TimestampTouchIntervalMs };
        await engine.Config(true, ctx.User);
        Assert(engine.GetCredentialById(row.ID) != null, 'CredentialEngine does not hold the fixture credential');
    },
    Teardown: async (ctx: IntegrationCheckContext) => {
        const f = fixture;
        fixture = undefined;
        skipReason = undefined;
        if (!f) {
            return;
        }
        CredentialEngine.Instance.TimestampTouchIntervalMs = f.IntervalMs;
        await Settle(EXTRA_STAMP_SETTLE_MS); // a stamp still in flight would save onto the deleted row
        const auditRows = await idsWhere(ctx, 'MJ: Audit Logs', `RecordID='${f.CredentialID}'`).catch((e: Error) => {
            console.error(`[${BUNDLE}] ${e.message}`);
            return [];
        });
        for (const id of auditRows) {
            await deleteRow(ctx, 'MJ: Audit Logs', id);
        }
        await deleteRow(ctx, ENTITY, f.CredentialID);
    },
});

async function checkCus1ReaderStampsLastUsedAt(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const before = await stored(ctx);
    const updatesBefore = await updateCount(ctx);
    let landed = false;
    const errors = await errorsDuring(async () => {
        for (let i = 0; i < REPEATED_READS; i++) {
            const resolved = await CredentialEngine.Instance.GetCredential('', { credentialId: f.CredentialID, contextUser: f.Reader, subsystem: 'IT243' });
            AssertEqual(resolved.values.apiKey, 'it243-original', 'CUS1: the restricted caller resolves the key');
        }
        landed = await stampLands(ctx, 'LastUsedAt', before.LastUsedAt);
        await Settle(EXTRA_STAMP_SETTLE_MS);
    });
    AssertEqual(errors.length, 0, `CUS1: ${REPEATED_READS} reads logged no error; first: ${errors[0]?.slice(0, 160)}`);
    Assert(landed, 'CUS1: LastUsedAt did not advance after a read by a caller who cannot edit credentials');
    AssertEqual(await updateCount(ctx) - updatesBefore, 1, `CUS1: ${REPEATED_READS} reads inside one interval save one stamp`);
    AssertEqual((await stored(ctx)).Values, before.Values, 'CUS1: the stamp left Values unchanged');
}

async function checkCus2ReaderStampsLastValidatedAt(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const before = await stored(ctx);
    // ValidateCredential returns early for a type with no endpoint. Set one on the engine's copy of
    // the type only; nothing is saved, and the engine's default endpoint call makes no request.
    const type = CredentialEngine.Instance.CredentialTypes.find(t => UUIDsEqual(t.ID, f.CredentialTypeID))!;
    const endpoint = type.ValidationEndpoint;
    type.ValidationEndpoint = 'https://it243.invalid/validate';
    try {
        const errors = await errorsDuring(async () => {
            await CredentialEngine.Instance.ValidateCredential(f.CredentialID, f.Reader);
            Assert(await stampLands(ctx, 'LastValidatedAt', before.LastValidatedAt), 'CUS2: LastValidatedAt did not advance for a caller who cannot edit credentials');
        });
        AssertEqual(errors.length, 0, `CUS2: validation logged no error; first: ${errors[0]?.slice(0, 160)}`);
    } finally {
        type.ValidationEndpoint = endpoint;
    }
}

async function checkCus3StampNeverRevertsARotation(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const engine = CredentialEngine.Instance;
    engine.TimestampTouchIntervalMs = 0; // stamp on every read, so each round has one in flight
    try {
        for (let round = 0; round < ROTATION_ROUNDS; round++) {
            const before = (await stored(ctx)).LastUsedAt;
            const apiKey = `it243-rotated-${round}`;
            // A direct save is outside the engine's write queue, as a save from another server is.
            await Promise.all([
                engine.GetCredential('', { credentialId: f.CredentialID, contextUser: f.Reader, subsystem: 'IT243' }),
                setValuesDirectly(ctx, apiKey),
            ]);
            Assert(await stampLands(ctx, 'LastUsedAt', before), `CUS3 round ${round}: the stamp did not land`);
            AssertEqual(JSON.parse((await stored(ctx)).Values).apiKey, apiKey, `CUS3 round ${round}: the stamp reverted the rotated key`);
        }
    } finally {
        engine.TimestampTouchIntervalMs = f.IntervalMs;
    }
}

async function checkCus4ReaderStillCannotEdit(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const before = (await stored(ctx)).Values;
    // Filled from a row the test user loaded, because the caller may not be able to load it at all.
    const source = await ctx.Provider.GetEntityObject<MJCredentialEntity>(ENTITY, ctx.User);
    Assert(await source.Load(f.CredentialID), 'CUS4: the fixture credential did not load');
    const row = await ctx.Provider.GetEntityObject<MJCredentialEntity>(ENTITY, f.Reader);
    await row.LoadFromData(source.GetAll());
    row.Values = JSON.stringify({ apiKey: 'it243-forged' });
    AssertEqual(await row.Save(), false, 'CUS4: a restricted caller cannot save a credential');
    AssertEqual((await stored(ctx)).Values, before, 'CUS4: the stored key is unchanged');
}

async function checkCus5AuditNamesTheCaller(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const subsystem = `IT243-audit-${Date.now()}`;
    const errors = await errorsDuring(async () => {
        await CredentialEngine.Instance.GetCredential('', { credentialId: f.CredentialID, contextUser: f.Reader, subsystem });
    });
    AssertEqual(errors.length, 0, `CUS5: the read logged no error; first: ${errors[0]?.slice(0, 160)}`);
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ UserID: string; Status: string }>({
        EntityName: 'MJ: Audit Logs', ExtraFilter: `RecordID='${f.CredentialID}' AND Details LIKE '%${subsystem}%'`,
        Fields: ['ID', 'UserID', 'Status'], ResultType: 'simple', BypassCache: true,
    }, ctx.User);
    Assert(rows.Success, `CUS5: audit query failed: ${rows.ErrorMessage}`);
    AssertEqual(rows.Results.length, 1, 'CUS5: one audit row for one read');
    Assert(UUIDsEqual(rows.Results[0].UserID, f.Reader.ID), 'CUS5: the audit row names the caller');
    AssertEqual(rows.Results[0].Status, 'Success', 'CUS5: the audit row status');
}

export const CredentialUsageStampChecks: NamedCheck[] = [
    { Id: `${BUNDLE}.CUS1`, Name: 'CUS1: a caller who cannot edit credentials advances LastUsedAt once per interval, logs nothing, and leaves Values alone', Fn: checkCus1ReaderStampsLastUsedAt, RequiresMutation: true },
    { Id: `${BUNDLE}.CUS2`, Name: 'CUS2: the same caller advances LastValidatedAt through ValidateCredential', Fn: checkCus2ReaderStampsLastValidatedAt, RequiresMutation: true },
    { Id: `${BUNDLE}.CUS3`, Name: 'CUS3: a stamp racing a key rotation outside the engine never reverts the new key', Fn: checkCus3StampNeverRevertsARotation, RequiresMutation: true },
    { Id: `${BUNDLE}.CUS4`, Name: 'CUS4: the caller still cannot save a credential', Fn: checkCus4ReaderStillCannotEdit, RequiresMutation: true },
    { Id: `${BUNDLE}.CUS5`, Name: 'CUS5: the read writes one access audit row that names the caller', Fn: checkCus5AuditNamesTheCaller, RequiresMutation: true },
];

for (const check of CredentialUsageStampChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
