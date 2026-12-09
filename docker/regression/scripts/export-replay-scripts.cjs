/**
 * Writes the replay scripts that the stack database holds to a file, one JSON line per test:
 * { Name, Script, Pending }. Script and Pending are JSON text or null.
 *
 * Usage (in the test-runner container): node export-replay-scripts.cjs <output file>
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('./lib/db.cjs');

const QUERY = `
    SELECT Name,
           JSON_QUERY(Configuration, '$.ReplayScript') AS Script,
           JSON_QUERY(Configuration, '$.PendingReplayScript') AS Pending
    FROM __mj.Test
    WHERE JSON_QUERY(Configuration, '$.ReplayScript') IS NOT NULL
       OR JSON_QUERY(Configuration, '$.PendingReplayScript') IS NOT NULL
    ORDER BY Name`;

async function main() {
    const output = process.argv[2];
    if (!output) throw new Error('Usage: export-replay-scripts.cjs <output file>');
    const pool = await connect();
    const result = await pool.request().query(QUERY);
    await pool.close();
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, result.recordset.map((row) => JSON.stringify(row)).join('\n') + '\n');
    console.log(`Exported the scripts of ${result.recordset.length} tests to ${output}`);
}

main().catch((error) => {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
});
