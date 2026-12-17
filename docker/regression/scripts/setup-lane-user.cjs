/**
 * Creates the user that the regression lanes use for MJAPI calls of their own, and gives it
 * the Developer role. That role holds the `Diagnostics: Run Sessions` authorization, which a
 * lane needs to start a diagnostics session for the user of a test.
 *
 * Runs in db-setup after the test users, before MJAPI starts. Re-runs are harmless.
 */
const path = require('path');
const { spawnSync } = require('child_process');
const { sql, connect } = require('./lib/db.cjs');

const EMAIL = process.env.LANE_USER_EMAIL || 'cu-lane@regression.test';
const ROLE = 'Developer';

(async () => {
    const setup = spawnSync(process.execPath, [path.join(__dirname, 'setup-test-user.cjs')], {
        env: { ...process.env, TEST_UID: EMAIL },
        stdio: 'inherit',
    });
    if (setup.status !== 0) {
        throw new Error(`setup-test-user.cjs failed for ${EMAIL}`);
    }
    const pool = await connect();
    try {
        const request = () => pool.request().input('email', sql.NVarChar, EMAIL).input('role', sql.NVarChar, ROLE);
        const assigned = (await request().query(
            `SELECT 1 AS found FROM __mj.UserRole ur
             JOIN __mj.[User] u ON u.ID = ur.UserID JOIN __mj.[Role] r ON r.ID = ur.RoleID
             WHERE u.Email = @email AND r.Name = @role`)).recordset.length > 0;
        if (!assigned) {
            await request().query(
                `INSERT INTO __mj.UserRole (UserID, RoleID)
                 SELECT u.ID, r.ID FROM __mj.[User] u CROSS JOIN __mj.[Role] r WHERE u.Email = @email AND r.Name = @role`);
        }
        console.log(`  Lane user ${EMAIL}: role ${ROLE} ${assigned ? 'already assigned' : 'assigned'}`);
    } finally {
        await pool.close();
    }
})().catch((err) => {
    console.error(`  Lane user setup failed: ${err.message}`);
    process.exit(1);
});
