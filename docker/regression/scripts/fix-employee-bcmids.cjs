/**
 * Gives each employee a BCMID that is the same in every new database: its record ID.
 * The database default is a random value, and the Employees grid shows BCMID in each row, so a
 * replay script that finds a row by its text needs a value that does not change.
 */
const { connect } = require('./lib/db.cjs');

async function main() {
    const pool = await connect();
    const result = await pool.request().query('UPDATE __mj.Employee SET BCMID = ID WHERE BCMID <> ID');
    await pool.close();
    console.log(`  Set the BCMID of ${result.rowsAffected[0]} employees to the record ID`);
}

main().catch((error) => {
    console.error(`  Employee BCMID step failed: ${error.message}`);
    process.exit(1);
});
