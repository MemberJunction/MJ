/**
 * Creates one MJ user for each regression test, plus the records that some tests need their
 * user to own.
 *
 * A test names its user in `auth.bindings`: an `APIKey` method with header `X-MJ-Dev-User`
 * whose key is the user's email. The dev login proxy (dev-auth-proxy.cjs) logs the browser in
 * as that user. This script reads the emails from the test files, then:
 *
 *   1. runs setup-test-user.cjs for each email (user, roles, applications, favorites);
 *   2. seeds the extra records and user attributes listed in test-user-fixtures.json:
 *      - `owners`: promotes the user to `Type = 'Owner'` (required for Owner-only screens such as
 *        Admin App Roles and Security Center edits);
 *      - `conversations`: the conversation fixture, owned by the user;
 *      - `lists`: copies of the shared test user's lists and their records;
 *      - `dashboards`: a dashboard with no parts, or with `copyOf` a copy of an installed
 *        dashboard. An entry with `app` is made only when that Open App is installed.
 *
 * Runs in db-setup, before MJAPI starts: MJAPI reads the users one time at start, and dev
 * login finds a user only in that cache. Re-runs are harmless.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sql, connect } = require('./lib/db.cjs');
const { isRegressionTestFile } = require('./lib/test-names.cjs');

const TESTS_DIR = process.env.REGRESSION_TESTS_DIR || '/app/metadata-optional/regression-test/tests/regression';
const FIXTURES_FILE = process.env.TEST_USER_FIXTURES || '/app/docker/regression/test-user-fixtures.json';
const CONVERSATION_FIXTURE = process.env.CONVERSATION_FIXTURE || '/app/test-metadata/conversations/.conversations.json';
const SHARED_USER_EMAIL = process.env.TEST_UID || 'computeruse@bluecypress.io';
const DEV_USER_HEADER = 'x-mj-dev-user';
const PARALLEL = 6;

/** Returns the dev login emails that the test files name, sorted, each one time. */
function readTestUserEmails(testsDir = TESTS_DIR) {
    const emails = new Set();
    for (const file of fs.readdirSync(testsDir)) {
        if (!isRegressionTestFile(file)) {
            continue;
        }
        const parsed = JSON.parse(fs.readFileSync(path.join(testsDir, file), 'utf8'));
        for (const record of Array.isArray(parsed) ? parsed : [parsed]) {
            const input = JSON.parse(record.fields?.InputDefinition || '{}');
            for (const binding of input.auth?.bindings ?? []) {
                const method = binding.method ?? {};
                if (method.Type === 'APIKey' && String(method.HeaderName).toLowerCase() === DEV_USER_HEADER && method.Key) {
                    emails.add(method.Key);
                }
            }
        }
    }
    return [...emails].sort();
}

/** Runs a sibling script with extra environment variables. Resolves to its exit code. */
function runScript(script, env) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(__dirname, script)], {
            env: { ...process.env, ...env },
            stdio: ['ignore', 'ignore', 'inherit'],
        });
        child.on('close', resolve);
    });
}

/** Runs setup-test-user.cjs for every email, a few at a time. Returns the emails that failed. */
async function createUsers(emails) {
    const queue = [...emails];
    const failed = [];
    const worker = async () => {
        for (let email = queue.shift(); email; email = queue.shift()) {
            if (await runScript('setup-test-user.cjs', { TEST_UID: email }) !== 0) {
                failed.push(email);
            }
        }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return failed;
}

/** Seeds the conversation fixture with `email` as the owner of every conversation and message. */
async function seedConversations(email) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conversations-'));
    const file = path.join(dir, 'conversations.json');
    const fixture = fs.readFileSync(CONVERSATION_FIXTURE, 'utf8')
        .replace(/(@lookup:MJ: Users\.Email=)[^"]+/g, (_match, prefix) => `${prefix}${email}`);
    fs.writeFileSync(file, fixture);
    const code = await runScript('seed-conversations.cjs', { CONVERSATION_FIXTURE: file });
    if (code !== 0) {
        throw new Error(`conversation seed failed for ${email}`);
    }
}

/** Copies the shared test user's lists, with their records, to the user. Skips a list name the user already has. */
async function copyLists(pool, email) {
    const result = await pool.request()
        .input('email', sql.NVarChar, email)
        .input('source', sql.NVarChar, SHARED_USER_EMAIL)
        .query(`
            DECLARE @userId uniqueidentifier = (SELECT ID FROM __mj.[User] WHERE Email = @email);
            DECLARE @map TABLE (OldID uniqueidentifier, NewID uniqueidentifier);
            INSERT @map
            SELECT l.ID, NEWID()
            FROM __mj.List l
            JOIN __mj.[User] u ON u.ID = l.UserID
            WHERE u.Email = @source
              AND NOT EXISTS (SELECT 1 FROM __mj.List e WHERE e.UserID = @userId AND e.Name = l.Name);
            INSERT __mj.List (ID, Name, Description, EntityID, UserID, CategoryID, RefreshMode, UseSnapshot)
            SELECT m.NewID, l.Name, l.Description, l.EntityID, @userId, l.CategoryID, l.RefreshMode, l.UseSnapshot
            FROM __mj.List l JOIN @map m ON m.OldID = l.ID;
            INSERT __mj.ListDetail (ListID, RecordID, Sequence, Status, AdditionalData)
            SELECT m.NewID, d.RecordID, d.Sequence, d.Status, d.AdditionalData
            FROM __mj.ListDetail d JOIN @map m ON m.OldID = d.ListID;
            SELECT COUNT(*) AS copied FROM @map;`);
    return result.recordset[0].copied;
}

/** The names of the Open Apps that are installed and active in the database. */
async function installedOpenApps(pool) {
    const result = await pool.request().query(`SELECT Name FROM __mj.OpenApp WHERE Status = 'Active'`);
    return new Set(result.recordset.map((row) => row.Name));
}

/** The content of a new dashboard with no parts, as the Dashboards app saves it. */
const BLANK_DASHBOARD = JSON.stringify({
    layout: null,
    settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
});

/** Makes a dashboard with no parts named `name` that the user owns. */
async function createBlankDashboard(pool, { user, name }) {
    const result = await pool.request()
        .input('email', sql.NVarChar, user)
        .input('name', sql.NVarChar, name)
        .input('config', sql.NVarChar, BLANK_DASHBOARD)
        .query(`
            DECLARE @userId uniqueidentifier = (SELECT ID FROM __mj.[User] WHERE Email = @email);
            INSERT __mj.Dashboard (Name, Description, UserID, UIConfigDetails, Type, Scope)
            SELECT @name, '', @userId, @config, 'Config', 'Global'
            WHERE @userId IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM __mj.Dashboard e WHERE e.Name = @name AND e.UserID = @userId);
            SELECT @@ROWCOUNT AS copied,
                   (SELECT COUNT(*) FROM __mj.Dashboard e WHERE e.Name = @name AND e.UserID = @userId) AS present;`);
    return result.recordset[0];
}

/** Copies the dashboard named `copyOf` to a dashboard named `name` that the user owns. */
async function copyDashboard(pool, { user, name, copyOf }) {
    const result = await pool.request()
        .input('email', sql.NVarChar, user)
        .input('name', sql.NVarChar, name)
        .input('copyOf', sql.NVarChar, copyOf)
        .query(`
            DECLARE @userId uniqueidentifier = (SELECT ID FROM __mj.[User] WHERE Email = @email);
            INSERT __mj.Dashboard (Name, Description, UserID, UIConfigDetails, Type, Scope, ApprovalStatus)
            SELECT TOP 1 @name, d.Description, @userId, d.UIConfigDetails, d.Type, 'Global', d.ApprovalStatus
            FROM __mj.Dashboard d
            WHERE d.Name = @copyOf AND @userId IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM __mj.Dashboard e WHERE e.Name = @name AND e.UserID = @userId)
            ORDER BY d.__mj_CreatedAt;
            SELECT @@ROWCOUNT AS copied,
                   (SELECT COUNT(*) FROM __mj.Dashboard e WHERE e.Name = @name AND e.UserID = @userId) AS present;`);
    return result.recordset[0];
}

/** Promotes `email` to `Type = 'Owner'` so Owner-only admin screens allow edits. */
async function promoteOwner(pool, email) {
    const result = await pool.request()
        .input('email', sql.NVarChar, email)
        .query(`
            UPDATE __mj.[User]
            SET Type = 'Owner'
            WHERE Email = @email AND LTRIM(RTRIM(Type)) <> 'Owner';
            SELECT @@ROWCOUNT AS updated;`);
    return result.recordset[0].updated > 0;
}

/** Seeds one completed AI Agent Run with two steps owned by `email` so RLS-protected agent-run views show data. */
async function seedAgentRun(pool, email) {
    const result = await pool.request()
        .input('email', sql.NVarChar, email)
        .query(`
            DECLARE @userId uniqueidentifier = (SELECT ID FROM __mj.[User] WHERE Email = @email);
            IF @userId IS NULL BEGIN SELECT 0 AS created; RETURN; END;
            IF EXISTS (SELECT 1 FROM __mj.AIAgentRun WHERE UserID = @userId AND Status = 'Completed')
            BEGIN SELECT 0 AS created; RETURN; END;

            DECLARE @agentId uniqueidentifier = COALESCE(
                (SELECT TOP 1 ID FROM __mj.AIAgent WHERE Name = 'Memory Manager'),
                (SELECT TOP 1 ID FROM __mj.AIAgent WHERE Status = 'Active' ORDER BY Name)
            );
            IF @agentId IS NULL BEGIN SELECT 0 AS created; RETURN; END;

            DECLARE @runId uniqueidentifier = NEWID();
            DECLARE @start datetimeoffset(7) = DATEADD(minute, -5, SYSDATETIMEOFFSET());
            DECLARE @mid datetimeoffset(7) = DATEADD(minute, -4, SYSDATETIMEOFFSET());
            DECLARE @end datetimeoffset(7) = DATEADD(minute, -3, SYSDATETIMEOFFSET());

            INSERT __mj.AIAgentRun (
                ID, AgentID, Status, StartedAt, CompletedAt, Success, UserID,
                Result, FinalStep, TotalTokensUsed, TotalPromptTokensUsed,
                TotalCompletionTokensUsed, TotalCost, TotalPromptIterations
            ) VALUES (
                @runId, @agentId, 'Completed', @start, @end, 1, @userId,
                'Regression fixture agent run completed successfully.', 'Success',
                420, 300, 120, 0.001200, 1
            );

            INSERT __mj.AIAgentRunStep (
                ID, AgentRunID, StepNumber, StepType, StepName, Status,
                StartedAt, CompletedAt, Success, InputData, OutputData
            ) VALUES
                (NEWID(), @runId, 1, 'Prompt', 'Analyze Request', 'Completed',
                 @start, @mid, 1, '{"query":"summarize"}', '{"intent":"summary"}'),
                (NEWID(), @runId, 2, 'Actions', 'Generate Response', 'Completed',
                 @mid, @end, 1, '{"intent":"summary"}', '{"status":"ok"}');

            SELECT 1 AS created;`);
    return result.recordset[0].created;
}

module.exports = { readTestUserEmails };

if (require.main === module) {
    (async () => {
        const emails = readTestUserEmails();
        if (emails.length === 0) {
            console.log('  No test names a dev login user — nothing to do');
            return;
        }

        const failed = await createUsers(emails);
        console.log(`  Test users: ${emails.length - failed.length} of ${emails.length} ready`);
        if (failed.length > 0) {
            throw new Error(`user setup failed for: ${failed.join(', ')}`);
        }

        const fixtures = JSON.parse(fs.readFileSync(FIXTURES_FILE, 'utf8'));
        const known = new Set(emails);
        const unknown = [
            ...(fixtures.owners ?? []),
            ...(fixtures.conversations ?? []),
            ...(fixtures.lists ?? []),
            ...(fixtures.agentRuns ?? []),
            ...(fixtures.dashboards ?? []).map((d) => d.user),
        ].filter((email) => !known.has(email));
        if (unknown.length > 0) {
            throw new Error(`test-user-fixtures.json names users that no test uses: ${[...new Set(unknown)].join(', ')}`);
        }

        for (const email of fixtures.conversations ?? []) {
            await seedConversations(email);
        }
        console.log(`  Conversation fixture: ${(fixtures.conversations ?? []).length} users`);

        const pool = await connect();
        for (const email of fixtures.owners ?? []) {
            console.log(`  Owner type for ${email}: ${(await promoteOwner(pool, email)) ? 'updated' : 'already Owner'}`);
        }
        for (const email of fixtures.lists ?? []) {
            console.log(`  Lists for ${email}: ${await copyLists(pool, email)} copied`);
        }
        for (const email of fixtures.agentRuns ?? []) {
            console.log(`  Agent run for ${email}: ${(await seedAgentRun(pool, email)) ? 'created' : 'exists'}`);
        }
        const installedApps = await installedOpenApps(pool);
        for (const dashboard of fixtures.dashboards ?? []) {
            if (dashboard.app && !installedApps.has(dashboard.app)) {
                console.log(`  Dashboard '${dashboard.name}' for ${dashboard.user}: not made, the Open App ${dashboard.app} is not installed`);
                continue;
            }
            const { copied, present } = dashboard.copyOf ? await copyDashboard(pool, dashboard) : await createBlankDashboard(pool, dashboard);
            if (!present) {
                throw new Error(`cannot make dashboard '${dashboard.name}' for ${dashboard.user}${dashboard.copyOf ? ` — dashboard '${dashboard.copyOf}' not found` : ''}`);
            }
            console.log(`  Dashboard '${dashboard.name}' for ${dashboard.user}: ${copied ? 'created' : 'exists'}`);
        }
        await pool.close();
    })().catch((err) => {
        console.error(`  Per-test user setup failed: ${err.message}`);
        process.exit(1);
    });
}
