/** The SQL Server error number of a statement that was chosen as a deadlock victim. */
const DEADLOCK_VICTIM = 1205;

/**
 * Runs `work` and runs it again each time SQL Server picks it as a deadlock victim, at most
 * `attempts` times in total. Other errors, and the deadlock error of the last attempt, are thrown.
 * `work` must be safe to run again: SQL Server rolls back only the statement that lost.
 */
async function RetryOnDeadlock(work, { attempts = 5, waitMs = 500 } = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await work();
        } catch (err) {
            if (err?.number !== DEADLOCK_VICTIM || attempt >= attempts) {
                throw err;
            }
            await new Promise((resolve) => setTimeout(resolve, waitMs * attempt * (0.5 + Math.random())));
        }
    }
}

module.exports = { RetryOnDeadlock };
