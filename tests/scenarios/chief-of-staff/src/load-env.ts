import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Loads the scenario `.env` file BEFORE `@memberjunction/server-bootstrap` evaluates `LoadConfig()`.
 * If an explicit `--env <path>` (or `--env=<path>`) is supplied and does not exist, throws immediately
 * rather than silently falling back to ambient environment variables.
 */
const argv = process.argv.slice(2);
let explicitEnvPath: string | null = null;
for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--env' && argv[i + 1]) {
        explicitEnvPath = argv[i + 1];
        break;
    }
    if (arg.startsWith('--env=')) {
        explicitEnvPath = arg.slice('--env='.length);
        break;
    }
}

if (explicitEnvPath !== null) {
    const resolvedExplicit = path.resolve(explicitEnvPath);
    if (!fs.existsSync(resolvedExplicit)) {
        throw new Error(`Scenario --env file not found: ${resolvedExplicit}`);
    }
    dotenv.config({ path: resolvedExplicit, override: true });
} else {
    const defaultEnv = path.join(process.cwd(), '.env');
    if (fs.existsSync(defaultEnv)) {
        dotenv.config({ path: defaultEnv, override: false });
    }
}
