/** Only the read-only capability query is needed from the fixture's SQL Server pool. */
interface FixturePool {
    query(statement: string): Promise<{ recordset: ReadonlyArray<{ CanManageLogins: number | null }> }>;
}

// The CLI shares one pool across bundles. Never reuse another connection pool's result.
const loginCapabilities = new WeakMap<FixturePool, Promise<number | null>>();

async function readLoginCapability(pool: FixturePool): Promise<number | null> {
    // The fixture must both create its disposable logins and drop them during cleanup.
    const result = await pool.query("SELECT HAS_PERMS_BY_NAME(NULL, NULL, 'ALTER ANY LOGIN') AS CanManageLogins");
    return result.recordset[0]?.CanManageLogins ?? null;
}

/** Fail before any SQL Server fixture writes if the runner cannot manage temporary logins. */
export async function AssertFixtureLoginCapability(pool: FixturePool, bundle: string): Promise<void> {
    let capability = loginCapabilities.get(pool);
    if (!capability) {
        capability = readLoginCapability(pool);
        loginCapabilities.set(pool, capability);
    }

    const allowed = await capability.catch((error: Error) => {
        loginCapabilities.delete(pool);
        throw new Error(`${bundle} SQL Server fixture could not check ALTER ANY LOGIN before setup.`, { cause: error });
    });
    if (allowed !== 1) {
        const reason = allowed === 0 ? 'lacks' : 'could not verify';
        throw new Error(
            `${bundle} SQL Server fixture runner ${reason} ALTER ANY LOGIN for temporary login creation and cleanup. ` +
            'Use the designated CLI fixture account on an isolated SQL Server instance. Keep MJAPI permissions unchanged.'
        );
    }
}
