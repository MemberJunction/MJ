/**
 * Seed the regression-test user with everything they need to "feel real" on
 * a fresh database, before the browser ever authenticates:
 *
 *   1. Upsert the user (TEST_UID, default computeruse@bluecypress.io)
 *   2. Assign UI + Integration roles
 *   3. Pin every Active application to the user (UserApplication)
 *   4. Pin every entity within those apps (UserApplicationEntity)
 *   5. Seed example data from the core records of test-metadata (employees and companies):
 *      - 5 employees → "Key Employees" list
 *      - 6 employees (3 shared with Key Employees) → "New Hires" list
 *      - 3 companies → "Partner Companies" list
 *      - the 5 key employees + the 3 companies → favorites
 *
 * Why SQL and not just metadata sync? mj-sync may fail (System user bootstrap
 * issues on a fresh DB) or autoCreateNewUsers may create the user with only
 * the UI role. This script guarantees the user + both roles exist before the
 * browser logs in. The Lists themselves are created via metadata sync, but
 * their CONTENTS need to reference actual record IDs which only exist after
 * the test metadata push — keeping this in SQL avoids stamping
 * environment-specific record IDs into the metadata files. Employees are
 * found by email and companies by name.
 *
 * Bulk SQL is fine here — we run pre-login on a fresh DB, so MJAPI has no
 * user-scoped cache to invalidate yet.
 */

const { sql, connect } = require('./lib/db.cjs');

/** The application lock that parallel runs take to add users and roles one at a time. */
const USER_LOCK = 'regression-test-user-setup';

const EMPLOYEES_ENTITY = 'MJ: Employees';
const COMPANIES_ENTITY = 'MJ: Companies';

/** The first five employees of test-metadata/employees. */
const KEY_EMPLOYEE_EMAILS = [
    'avery.castillo@aurora-analytics.example',
    'brooke.nakamura@aurora-analytics.example',
    'carlos.mendes@bluewater-logistics.example',
    'dalia.hassan@cobalt-manufacturing.example',
    'ethan.brooks@driftwood-media.example',
];

/** Three more employees of test-metadata/employees. */
const NEW_HIRE_EMAILS = [
    'farah.qureshi@aurora-analytics.example',
    'gideon.park@bluewater-logistics.example',
    'hana.kimura@evergreen-health.example',
];

/** Companies of test-metadata/companies, in name order. */
const PARTNER_COMPANIES = ['Aurora Analytics', 'Bluewater Logistics', 'Cobalt Manufacturing'];

/** Returns an entity's ID and its quoted `[schema].[table]`, or null when the entity is missing. */
async function entityTable(pool, entityName) {
    const row = (await pool.request()
        .input('name', sql.NVarChar, entityName)
        .query('SELECT ID, SchemaName, BaseTable FROM __mj.Entity WHERE Name = @name')).recordset[0];
    if (!row) {
        return null;
    }
    const quote = (name) => `[${name.replace(/]/g, ']]')}]`;
    return { id: row.ID, table: `${quote(row.SchemaName)}.${quote(row.BaseTable)}` };
}

/** Adds one input per email to the request and returns `(@p0, 1), (@p1, 2), ...` for a VALUES list. */
function emailValues(request, emails, prefix) {
    return emails.map((email, i) => {
        request.input(`${prefix}${i}`, sql.NVarChar, email);
        return `(@${prefix}${i}, ${i + 1})`;
    }).join(', ');
}

/**
 * Runs `work` in a transaction that holds the exclusive application lock USER_LOCK. The triggers
 * on User and UserRole deadlock when parallel runs insert at the same time.
 */
async function withUserLock(pool, work) {
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
        await transaction.request().query(`
            DECLARE @result int;
            EXEC @result = sp_getapplock @Resource = N'${USER_LOCK}', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 120000;
            IF @result < 0 THROW 50000, 'Timed out waiting for the test user lock', 1;`);
        const result = await work(transaction);
        await transaction.commit();
        return result;
    } catch (err) {
        await transaction.rollback().catch(() => undefined);
        throw err;
    }
}

/** Steps 1-2: makes the user if it is missing and gives it the UI and Integration roles. Returns the user ID. */
async function upsertUserAndRoles(db, email) {
    // 1. Upsert user
    let userId = (await db.request()
        .input('email', sql.NVarChar, email)
        .query('SELECT ID FROM __mj.[User] WHERE Email = @email')).recordset[0]?.ID;

    if (!userId) {
        await db.request()
            .input('name', sql.NVarChar, email)
            .input('email', sql.NVarChar, email)
            .input('firstName', sql.NVarChar, 'Computer')
            .input('lastName', sql.NVarChar, 'Use')
            .input('type', sql.NChar, 'User')
            .query(`INSERT INTO __mj.[User] (Name, Email, FirstName, LastName, Type, IsActive, LinkedRecordType)
                    VALUES (@name, @email, @firstName, @lastName, @type, 1, 'None')`);
        userId = (await db.request()
            .input('email', sql.NVarChar, email)
            .query('SELECT ID FROM __mj.[User] WHERE Email = @email')).recordset[0].ID;
        console.log(`  Created user: ${email}`);
    } else {
        console.log(`  User exists: ${email} (${userId})`);
    }

    // 2. Ensure both UI and Integration roles are assigned.
    for (const roleName of ['UI', 'Integration']) {
        const roleRow = (await db.request()
            .input('name', sql.NVarChar, roleName)
            .query('SELECT ID FROM __mj.[Role] WHERE Name = @name')).recordset[0];
        if (!roleRow) {
            console.log(`  WARNING: Role not found: ${roleName}`);
            continue;
        }

        const exists = (await db.request()
            .input('userId', sql.UniqueIdentifier, userId)
            .input('roleId', sql.UniqueIdentifier, roleRow.ID)
            .query('SELECT 1 FROM __mj.UserRole WHERE UserID = @userId AND RoleID = @roleId')).recordset.length > 0;

        if (!exists) {
            await db.request()
                .input('userId', sql.UniqueIdentifier, userId)
                .input('roleId', sql.UniqueIdentifier, roleRow.ID)
                .query('INSERT INTO __mj.UserRole (UserID, RoleID) VALUES (@userId, @roleId)');
            console.log(`  Assigned role: ${roleName}`);
        } else {
            console.log(`  Role already assigned: ${roleName}`);
        }
    }
    return userId;
}

/** Runs steps 1-5 for one user. */
async function setUpUser(pool, email) {
    const userId = await withUserLock(pool, (transaction) => upsertUserAndRoles(transaction, email));

    // 3. Pin every Active application to the user.
    // MJAPI's autoCreateNewUsers (CreateUserApplicationRecords:true) only pins
    // apps where DefaultForNewUser=1 (~8 of 20 apps), leaving Admin/AI/etc.
    // hidden behind the configure modal. We pin the rest here.
    const appPin = await pool.request()
        .input('userId', sql.UniqueIdentifier, userId)
        .query(`
            INSERT INTO __mj.UserApplication (UserID, ApplicationID, Sequence, IsActive)
            SELECT @userId, a.ID, a.DefaultSequence, 1
            FROM __mj.Application a
            WHERE a.Status = 'Active'
              AND NOT EXISTS (
                  SELECT 1 FROM __mj.UserApplication ua
                  WHERE ua.UserID = @userId AND ua.ApplicationID = a.ID
              );
            SELECT @@ROWCOUNT AS pinned;
        `);
    console.log(`  Pinned ${appPin.recordset[0].pinned} applications to user`);

    // 4. Make every entity within those apps visible.
    // Without UserApplicationEntity rows, the user's app navigation shows the
    // app card but no entities under it.
    const entityPin = await pool.request()
        .input('userId', sql.UniqueIdentifier, userId)
        .query(`
            INSERT INTO __mj.UserApplicationEntity (UserApplicationID, EntityID, Sequence)
            SELECT ua.ID, ae.EntityID, ae.Sequence
            FROM __mj.UserApplication ua
            JOIN __mj.ApplicationEntity ae ON ae.ApplicationID = ua.ApplicationID
            WHERE ua.UserID = @userId
              AND NOT EXISTS (
                  SELECT 1 FROM __mj.UserApplicationEntity uae
                  WHERE uae.UserApplicationID = ua.ID AND uae.EntityID = ae.EntityID
              );
            SELECT @@ROWCOUNT AS pinned;
        `);
    console.log(`  Pinned ${entityPin.recordset[0].pinned} entities to user-applications`);

    // 5. Example data. Employees and companies come from the test metadata push.
    const employees = await entityTable(pool, EMPLOYEES_ENTITY);
    const companies = await entityTable(pool, COMPANIES_ENTITY);
    if (!employees || !companies) {
        console.log(`  WARNING: ${EMPLOYEES_ENTITY} or ${COMPANIES_ENTITY} not found — lists and favorites not seeded`);
        return;
    }

    // 5a. Fill the metadata-seeded "Key Employees" list with 5 employees.
    const keyRequest = pool.request().input('userId', sql.UniqueIdentifier, userId);
    const keyResult = await keyRequest.query(`
            DECLARE @listId UNIQUEIDENTIFIER = (
                SELECT TOP 1 ID FROM __mj.List WHERE UserID = @userId AND Name = 'Key Employees'
            );
            IF @listId IS NULL BEGIN SELECT 0 AS inserted; RETURN; END;

            INSERT INTO __mj.ListDetail (ListID, RecordID, Sequence, Status)
            SELECT @listId, CAST(p.ID AS NVARCHAR(255)), v.Ord, 'Active'
            FROM (VALUES ${emailValues(keyRequest, KEY_EMPLOYEE_EMAILS, 'key')}) v(Email, Ord)
            CROSS APPLY (SELECT TOP 1 ID FROM ${employees.table} WHERE Email = v.Email ORDER BY ID) p
            WHERE NOT EXISTS (
                SELECT 1 FROM __mj.ListDetail ld
                WHERE ld.ListID = @listId AND ld.RecordID = CAST(p.ID AS NVARCHAR(255))
            );
            SELECT @@ROWCOUNT AS inserted;
        `);
    console.log(`  Added ${keyResult.recordset[0].inserted} employees to the Key Employees list`);

    // 5b. Fill the metadata-seeded "Recent Sign-ups" list so it overlaps "VIP Members":
    // its first 3 employees plus 3 other employees (union 8, intersection 3).
    const signupsRequest = pool.request().input('userId', sql.UniqueIdentifier, userId);
    const signupsResult = await signupsRequest.query(`
            DECLARE @keyId UNIQUEIDENTIFIER = (
                SELECT TOP 1 ID FROM __mj.List WHERE UserID = @userId AND Name = 'Key Employees'
            );
            DECLARE @listId UNIQUEIDENTIFIER = (
                SELECT TOP 1 ID FROM __mj.List WHERE UserID = @userId AND Name = 'New Hires'
            );
            IF @keyId IS NULL OR @listId IS NULL BEGIN SELECT 0 AS inserted; RETURN; END;

            INSERT INTO __mj.ListDetail (ListID, RecordID, Sequence, Status)
            SELECT @listId, src.RecordID, ROW_NUMBER() OVER (ORDER BY src.Ord), 'Active'
            FROM (
                SELECT RecordID, Ord FROM (
                    SELECT TOP 3 ld.RecordID, ld.Sequence AS Ord FROM __mj.ListDetail ld
                    WHERE ld.ListID = @keyId
                    ORDER BY ld.Sequence, ld.RecordID
                ) shared
                UNION ALL
                SELECT CAST(p.ID AS NVARCHAR(255)), 100 + v.Ord
                FROM (VALUES ${emailValues(signupsRequest, NEW_HIRE_EMAILS, 'new')}) v(Email, Ord)
                CROSS APPLY (SELECT TOP 1 ID FROM ${employees.table} WHERE Email = v.Email ORDER BY ID) p
            ) src
            WHERE NOT EXISTS (
                SELECT 1 FROM __mj.ListDetail ld
                WHERE ld.ListID = @listId AND ld.RecordID = src.RecordID
            );
            SELECT @@ROWCOUNT AS inserted;
        `);
    console.log(`  Added ${signupsResult.recordset[0].inserted} employees to the New Hires list`);

    // 5c. Fill the metadata-seeded "Partner Companies" list with 3 companies.
    const partnerNames = PARTNER_COMPANIES.map((name) => `N'${name}'`).join(', ');
    const companiesResult = await pool.request()
        .input('userId', sql.UniqueIdentifier, userId)
        .query(`
            DECLARE @listId UNIQUEIDENTIFIER = (
                SELECT TOP 1 ID FROM __mj.List WHERE UserID = @userId AND Name = 'Partner Companies'
            );
            IF @listId IS NULL BEGIN SELECT 0 AS inserted; RETURN; END;

            INSERT INTO __mj.ListDetail (ListID, RecordID, Sequence, Status)
            SELECT @listId, src.RecordID, src.Ord, 'Active'
            FROM (
                SELECT TOP 3 CAST(m.ID AS NVARCHAR(255)) AS RecordID,
                       ROW_NUMBER() OVER (ORDER BY m.Name, m.ID) AS Ord
                FROM ${companies.table} m
                WHERE m.Name IN (${partnerNames})
                ORDER BY m.Name, m.ID
            ) src
            WHERE NOT EXISTS (
                SELECT 1 FROM __mj.ListDetail ld
                WHERE ld.ListID = @listId AND ld.RecordID = src.RecordID
            );
            SELECT @@ROWCOUNT AS inserted;
        `);
    console.log(`  Added ${companiesResult.recordset[0].inserted} companies to the Partner Companies list`);

    // 5d. Mark the key employees and the partner companies as favorites, so the
    // star icon has a "filled" state.
    const favRequest = pool.request()
        .input('userId', sql.UniqueIdentifier, userId)
        .input('employeesEntityId', sql.UniqueIdentifier, employees.id)
        .input('companiesEntityId', sql.UniqueIdentifier, companies.id);
    const favResult = await favRequest.query(`
            INSERT INTO __mj.UserFavorite (UserID, EntityID, RecordID)
            SELECT @userId, @employeesEntityId, CAST(p.ID AS NVARCHAR(255))
            FROM (VALUES ${emailValues(favRequest, KEY_EMPLOYEE_EMAILS, 'fav')}) v(Email, Ord)
            CROSS APPLY (SELECT TOP 1 ID FROM ${employees.table} WHERE Email = v.Email ORDER BY ID) p
            WHERE NOT EXISTS (
                SELECT 1 FROM __mj.UserFavorite uf
                WHERE uf.UserID = @userId AND uf.EntityID = @employeesEntityId
                  AND uf.RecordID = CAST(p.ID AS NVARCHAR(255))
            );
            DECLARE @employeeFavs INT = @@ROWCOUNT;

            INSERT INTO __mj.UserFavorite (UserID, EntityID, RecordID)
            SELECT TOP 3 @userId, @companiesEntityId, CAST(m.ID AS NVARCHAR(255))
            FROM ${companies.table} m
            WHERE m.Name IN (${partnerNames})
              AND NOT EXISTS (
                  SELECT 1 FROM __mj.UserFavorite uf
                  WHERE uf.UserID = @userId AND uf.EntityID = @companiesEntityId
                    AND uf.RecordID = CAST(m.ID AS NVARCHAR(255))
              )
            ORDER BY m.Name, m.ID;
            SELECT @employeeFavs + @@ROWCOUNT AS inserted;
        `);
    console.log(`  Added ${favResult.recordset[0].inserted} favorites`);
}

(async () => {
    const pool = await connect();
    await setUpUser(pool, process.env.TEST_UID || 'computeruse@bluecypress.io');
    await pool.close();
})().catch(e => {
    // Exits 1, so setup-per-test-users.cjs counts the user as not ready.
    console.error('  WARNING: SQL user setup failed:', e.message);
    process.exitCode = 1;
});
