/**
 * Database snapshot of the regression database, for repeat runs from the same data.
 *
 *   node db-snapshot.cjs create    makes the snapshot when there is none yet
 *   node db-snapshot.cjs restore   puts the database back to the snapshot
 *   node db-snapshot.cjs refresh   replaces the snapshot with the database as it is now
 *
 * The snapshot is a SQL Server database snapshot named `<database>_Clean`. A restore closes
 * all connections to the database, so stop MJAPI first (rerun-from-snapshot.sh does that).
 */

const { connect } = require('./lib/db.cjs');

// CREATE DATABASE ... AS SNAPSHOT and RESTORE need server rights. The test-runner logs in as the
// RLS bypass login, which has rights in one database only, so this script logs in as sa.
process.env.DB_USERNAME = 'sa';

const DATABASE = process.env.DB_DATABASE || 'MemberJunction_Test';
const SNAPSHOT = `${DATABASE}_Clean`;
const quote = (name) => `[${name.replace(/]/g, ']]')}]`;

async function snapshotExists(pool) {
    const result = await pool.request().input('name', SNAPSHOT)
        .query('SELECT 1 AS found FROM sys.databases WHERE name = @name AND source_database_id IS NOT NULL');
    return result.recordset.length > 0;
}

async function create(pool) {
    if (await snapshotExists(pool)) {
        console.log(`  Snapshot ${SNAPSHOT} exists — kept`);
        return;
    }
    const files = (await pool.request().input('name', DATABASE)
        .query('SELECT name, physical_name FROM sys.master_files WHERE database_id = DB_ID(@name) AND type = 0')).recordset;
    const fileList = files
        .map((f) => `(NAME = ${quote(f.name)}, FILENAME = '${f.physical_name.replace(/'/g, "''")}.clean')`)
        .join(', ');
    await pool.request().query(`CREATE DATABASE ${quote(SNAPSHOT)} ON ${fileList} AS SNAPSHOT OF ${quote(DATABASE)}`);
    console.log(`  Snapshot ${SNAPSHOT} created`);
}

async function restore(pool) {
    if (!(await snapshotExists(pool))) {
        throw new Error(`snapshot ${SNAPSHOT} not found — a test-runner start makes it`);
    }
    await pool.request().query(`ALTER DATABASE ${quote(DATABASE)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`);
    try {
        await pool.request().query(`RESTORE DATABASE ${quote(DATABASE)} FROM DATABASE_SNAPSHOT = '${SNAPSHOT.replace(/'/g, "''")}'`);
    } finally {
        await pool.request().query(`ALTER DATABASE ${quote(DATABASE)} SET MULTI_USER`);
    }
    console.log(`  Database ${DATABASE} restored from ${SNAPSHOT}`);
}

async function refresh(pool) {
    if (await snapshotExists(pool)) {
        await pool.request().query(`DROP DATABASE ${quote(SNAPSHOT)}`);
        console.log(`  Snapshot ${SNAPSHOT} removed`);
    }
    await create(pool);
}

const ACTIONS = { create, restore, refresh };

(async () => {
    const action = ACTIONS[process.argv[2]];
    if (!action) {
        throw new Error('usage: db-snapshot.cjs create|restore|refresh');
    }
    const pool = await connect({ withDatabase: false });
    try {
        await action(pool);
    } finally {
        await pool.close();
    }
})().catch((err) => {
    console.error(`  Snapshot ${process.argv[2] || ''} failed: ${err.message}`);
    process.exit(1);
});
