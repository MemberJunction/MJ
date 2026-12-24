/**
 * Diagnostics sessions for the regression lanes. Runs in the test-runner container. It logs in
 * as the lane user through the dev login proxy and calls MJAPI directly.
 *
 *   node diag-session.cjs start <sessions file>
 *       Starts one session per test of TEST_NAMES (JSON array or legacy comma-separated), limited to the user of
 *       that test. Writes the session ids to the file.
 *   node diag-session.cjs finish <sessions file> <failures folder>
 *       Stops every session of the file. For each test of FAILED_NAMES, builds the bundle and
 *       saves it as <failures folder>/<T number>/bundle.mjdiag.
 *
 * A failure here never fails the lane: the error goes into the sessions file and the exit
 * code stays 0.
 */
const fs = require('fs');
const path = require('path');
const { sql, connect } = require('./lib/db.cjs');
const { isRegressionTestFile, parseTestNames } = require('./lib/test-names.cjs');

const API = process.env.LANE_MJAPI_URL || 'http://mjapi:4000';
const DEV_LOGIN = process.env.LANE_DEV_LOGIN_URL || 'http://mjapi:4200/api/auth/dev-login';
const LANE_USER = process.env.LANE_USER_EMAIL || 'cu-lane@regression.test';
const TESTS_DIR = process.env.REGRESSION_TESTS_DIR || '/app/metadata-optional/regression-test/tests/regression';
const SESSION_MINUTES = 180;
const MUTATION = 'mutation($input: ExecuteRemoteOperationInput!){ ExecuteRemoteOperation(input:$input){ success resultCode outputJSON errorMessage } }';

function namesOf(variable) {
    return parseTestNames(process.env[variable] || '');
}

/** Returns test name → the dev login email of its user, from the test files. */
function readTestUsers() {
    const users = new Map();
    for (const file of fs.readdirSync(TESTS_DIR).filter(isRegressionTestFile)) {
        const fields = JSON.parse(fs.readFileSync(path.join(TESTS_DIR, file), 'utf8')).fields;
        const input = typeof fields.InputDefinition === 'string' ? JSON.parse(fields.InputDefinition) : fields.InputDefinition;
        users.set(fields.Name, input?.auth?.bindings?.[0]?.method?.Key);
    }
    return users;
}

async function userIdOf(pool, email) {
    const rows = (await pool.request().input('email', sql.NVarChar, email).query('SELECT ID FROM __mj.[User] WHERE Email = @email')).recordset;
    return rows[0]?.ID;
}

async function login() {
    const response = await fetch(DEV_LOGIN, { method: 'POST', headers: { 'x-mj-dev-user': LANE_USER } });
    const body = await response.json();
    if (!body.token) throw new Error(`dev login as ${LANE_USER} failed (${response.status}): ${body.error || 'no token'}`);
    return body.token;
}

async function runOperation(token, key, input) {
    const response = await fetch(`${API}/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: MUTATION, variables: { input: { operationKey: key, inputJSON: JSON.stringify(input), invokeMode: 'sync' } } }),
    });
    const result = (await response.json()).data?.ExecuteRemoteOperation;
    if (!result?.success) throw new Error(`${key}: ${result?.errorMessage || result?.resultCode || `HTTP ${response.status}`}`);
    return JSON.parse(result.outputJSON);
}

async function startOne(token, pool, name, email) {
    if (!email) throw new Error('the test names no user');
    const userId = await userIdOf(pool, email);
    if (!userId) throw new Error(`no MJ user with the email ${email}`);
    const started = await runOperation(token, 'Diagnostics.StartSession', {
        Name: `Regression ${name}`.slice(0, 100),
        Reason: 'Regression LLM lane: second run of a failed test',
        ScopeType: 'Users',
        Scope: { userIds: [userId] },
        ScrubLiterals: true,
        DurationMinutes: SESSION_MINUTES,
    });
    return started.SessionID;
}

async function start(sessionsFile) {
    const users = readTestUsers();
    const token = await login();
    const pool = await connect();
    const sessions = [];
    try {
        for (const name of namesOf('TEST_NAMES')) {
            const entry = { name, number: name.split(' ')[0], email: users.get(name) };
            try {
                entry.sessionId = await startOne(token, pool, name, entry.email);
            } catch (err) {
                entry.error = err.message;
            }
            sessions.push(entry);
        }
    } finally {
        await pool.close();
    }
    fs.writeFileSync(sessionsFile, JSON.stringify({ sessions }, null, 2) + '\n');
    console.log(`Started ${sessions.filter((s) => s.sessionId).length} of ${sessions.length} diagnostics sessions`);
}

/** Saves the bundle of a session. The download uses this container's address of MJAPI. */
async function saveBundle(token, entry, failuresDir) {
    const built = await runOperation(token, 'Diagnostics.BuildBundle', { SessionID: entry.sessionId, Name: `Regression ${entry.name}`.slice(0, 100), ScrubLiterals: true });
    const url = new URL(built.DownloadUrl);
    const response = await fetch(`${API}${url.pathname}${url.search}`);
    if (!response.ok) throw new Error(`bundle download failed (HTTP ${response.status})`);
    const target = path.join(failuresDir, entry.number, 'bundle.mjdiag');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
    entry.bundle = { sizeBytes: built.SizeBytes, findingsCount: built.FindingsCount };
}

async function finish(sessionsFile, failuresDir) {
    const state = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    const failed = new Set(namesOf('FAILED_NAMES'));
    const token = await login();
    for (const entry of state.sessions.filter((s) => s.sessionId)) {
        try {
            await runOperation(token, 'Diagnostics.StopSession', { SessionID: entry.sessionId });
            if (failed.has(entry.name)) await saveBundle(token, entry, failuresDir);
        } catch (err) {
            entry.error = err.message;
        }
    }
    fs.writeFileSync(sessionsFile, JSON.stringify(state, null, 2) + '\n');
    console.log(`Saved ${state.sessions.filter((s) => s.bundle).length} diagnostic bundles`);
}

(async () => {
    const [action, sessionsFile, failuresDir] = process.argv.slice(2);
    if (action === 'start' && sessionsFile) return start(sessionsFile);
    if (action === 'finish' && sessionsFile && failuresDir) return finish(sessionsFile, failuresDir);
    throw new Error('usage: diag-session.cjs start <sessions file> | finish <sessions file> <failures folder>');
})().catch((err) => {
    console.error(`Diagnostics sessions: ${err.message}`);
    const sessionsFile = process.argv[3];
    if (process.argv[2] === 'start' && sessionsFile) {
        try {
            fs.writeFileSync(sessionsFile, JSON.stringify({ sessions: [], error: err.message }, null, 2) + '\n', { flag: 'wx' });
        } catch (writeErr) {
            if (writeErr.code !== 'EEXIST') {
                console.error(`Diagnostics sessions: failed to write fallback file: ${writeErr.message}`);
            }
        }
    }
});
