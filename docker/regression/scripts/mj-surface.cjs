/**
 * Writes the database surface of MJ that Open App migrations use: each stored procedure of the
 * MJ schema with the start of its definition (the part that holds its parameters).
 *
 * Usage (in a container of the stack, database up): node mj-surface.cjs <output file>
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('./lib/db.cjs');

const MJ_SCHEMA = process.env.MJ_CORE_SCHEMA || '__mj';
const HEADER_LENGTH = 12000;
const QUERY = `
    SELECT p.name AS Name, LEFT(m.definition, ${HEADER_LENGTH}) AS Definition
    FROM sys.procedures p
    JOIN sys.sql_modules m ON m.object_id = p.object_id
    WHERE SCHEMA_NAME(p.schema_id) = @schema
    ORDER BY p.name`;

async function main() {
    const output = process.argv[2];
    if (!output) throw new Error('Usage: mj-surface.cjs <output file>');
    const pool = await connect();
    const result = await pool.request().input('schema', MJ_SCHEMA).query(QUERY);
    await pool.close();
    const Procedures = Object.fromEntries(result.recordset.map((row) => [row.Name, row.Definition]));
    const MJVersion = JSON.parse(fs.readFileSync('/app/packages/MJCore/package.json', 'utf8')).version;
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify({ MJVersion, Procedures }, null, 2)}\n`);
    console.log(`MJ surface: ${result.recordset.length} procedures written to ${output}`);
}

main().catch((error) => {
    console.error(`MJ surface: ${error.message}`);
    process.exit(1);
});
