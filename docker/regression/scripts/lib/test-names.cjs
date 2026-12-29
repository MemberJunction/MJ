/**
 * Parses and encodes exact regression test name lists passed via TEST_NAMES / FAILED_NAMES
 * and lane CLI helpers. Uses a JSON string array so commas and special characters in test
 * names round-trip losslessly, with fallback to legacy comma-separated input.
 */

function parseTestNames(raw) {
    if (typeof raw !== 'string' || raw.trim() === '') return [];
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
                return parsed.map((item) => item.trim()).filter(Boolean);
            }
        } catch {
            // Fall back to legacy comma-separated parsing.
        }
    }
    return trimmed.split(',').map((item) => item.trim()).filter(Boolean);
}

function formatTestNames(names) {
    const cleaned = (names ?? []).map((item) => String(item).trim()).filter(Boolean);
    return cleaned.length > 0 ? JSON.stringify(cleaned) : '';
}

function countTestNames(raw) {
    return parseTestNames(raw).length;
}

const TEST_ID_PATTERN = '(?:T\\d+|REG-MJ-\\d+)';
const TEST_FILE_RE = /^\.(?:T\d+|REG-MJ-\d+).*\.json$/;
const STRICT_TEST_FILE_RE = /^\.(?:T\d{3,}|REG-MJ-\d{4,})-.*\.json$/;
const TEST_ID_PREFIX_RE = /^(T\d+|REG-MJ-\d+)/;

function isRegressionTestFile(fileName) {
    return TEST_FILE_RE.test(fileName);
}

function isStrictRegressionTestFile(fileName) {
    return STRICT_TEST_FILE_RE.test(fileName);
}

function testIdOf(name) {
    return String(name ?? '').match(TEST_ID_PREFIX_RE)?.[1] ?? null;
}

module.exports = {
    TEST_ID_PATTERN,
    isRegressionTestFile,
    isStrictRegressionTestFile,
    testIdOf,
    parseTestNames,
    formatTestNames,
    countTestNames,
};

if (require.main === module) {
    const [mode, ...rest] = process.argv.slice(2);
    if (mode === '--nul') {
        const variable = rest[0] || 'TEST_NAMES';
        for (const name of parseTestNames(process.env[variable] || '')) {
            process.stdout.write(`${name}\0`);
        }
    } else if (mode === '--count') {
        process.stdout.write(`${countTestNames(rest[0] ?? '')}\n`);
    } else if (mode === '--encode') {
        process.stdout.write(`${formatTestNames(rest)}\n`);
    } else {
        process.stderr.write('usage: test-names.cjs --nul [envVar] | --count <value> | --encode <name>...\n');
        process.exit(2);
    }
}
