// Local experiment only. Run node .github/scripts/ci-compiler-reuse.mjs [samples]
// after pnpm install. Never read or populate a Turbo cache.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = file => readFileSync(file, 'utf8');

function fixture(temp, name) {
    const source = join(root, 'packages', name);
    const dir = join(temp, 'packages', name);
    cpSync(join(source, 'src'), join(dir, 'src'), { recursive: true });
    cpSync(join(source, 'package.json'), join(dir, 'package.json'));
    const pkg = JSON.parse(read(join(dir, 'package.json')));
    assert.equal(pkg.scripts.build, 'tsc && tsc-alias -f');
    const config = JSON.parse(read(join(source, 'tsconfig.json')));
    // Resolve installed external dependencies without linking a workspace or
    // resolving @memberjunction/global to an existing developer build.
    const types = join(root, 'node_modules/@types');
    config.compilerOptions.typeRoots = [types];
    if (name === 'MJGlobal') {
        config.compilerOptions.paths = { lodash: [join(types, 'lodash')], '*': [join(source, 'node_modules/*')] };
    }
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(config));
    return dir;
}

function snapshot(dir, suffix = '') {
    const dist = join(dir, 'dist');
    const hash = createHash('sha256');
    const files = readdirSync(dist, { recursive: true, withFileTypes: true })
        .filter(f => f.isFile() && f.name.endsWith(suffix)).map(f => join(f.parentPath, f.name)).sort();
    assert.ok(files.length, 'No outputs for ' + suffix);
    for (const file of files) hash.update(file.slice(dist.length)).update('\0').update(readFileSync(file));
    return hash.digest('hex');
}

function compile(cwd) {
    const start = performance.now();
    const run = (tool, ...args) => {
        const result = spawnSync(join(root, 'node_modules/.bin', tool), args, { cwd, encoding: 'utf8' });
        if (result.error) throw result.error;
        assert.equal(result.signal, null);
        return result;
    };
    const tsc = run('tsc', '--pretty', 'false', '--listEmittedFiles');
    if (tsc.status === 0) {
        const alias = run('tsc-alias', '-f');
        assert.equal(alias.status, 0, alias.stdout + alias.stderr);
    }
    const ms = Math.round(performance.now() - start);
    const lines = tsc.stdout.split(/\r?\n/);
    const emitted = lines.filter(line => line.startsWith('TSFILE:')).length;
    const diagnostics = lines.filter(line => !line.startsWith('TSFILE:')).join('\n') + tsc.stderr;
    return { ms, emitted, diagnostics, status: tsc.status };
}

export function verifyPair(seeded, clean, broken) {
    assert.equal(seeded.status, clean.status, seeded.diagnostics);
    assert.equal(seeded.diagnostics, clean.diagnostics);
    if (broken) {
        assert.notEqual(clean.status, 0);
        assert.match(clean.diagnostics, /TS2305: .*CompilerReuseProbe/);
    } else {
        assert.equal(clean.status, 0, clean.diagnostics);
        assert.ok(clean.emitted > 0);
        assert.equal(seeded.emitted, 0);
        assert.ok(clean.digest);
        assert.equal(seeded.digest, clean.digest, 'Seeded and clean outputs differ');
    }
}

function pilot(temp, samples) {
    cpSync(join(root, 'tsconfig.server.json'), join(temp, 'tsconfig.server.json'));
    const upstream = fixture(temp, 'MJGlobal');
    const downstream = fixture(temp, 'SQLDialect');
    const index = join(upstream, 'src/index.ts');
    const original = read(index);
    writeFileSync(join(downstream, 'src/compiler-reuse-probe.ts'),
        "import { CompilerReuseProbe } from '@memberjunction/global';\nexport const probe: number = CompilerReuseProbe();\n");

    function publish(value) {
        writeFileSync(index, original + (value ? `\nexport function CompilerReuseProbe(): number { return ${value}; }\n` : ''));
        const result = compile(upstream);
        assert.equal(result.status, 0, result.diagnostics);
        const installed = join(temp, 'node_modules/@memberjunction/global');
        for (const item of ['dist', 'package.json']) cpSync(join(upstream, item), join(installed, item), { recursive: true });
        return { js: snapshot(upstream, '.js'), types: snapshot(upstream, '.d.ts') };
    }

    const before = publish(1);
    const baseline = compile(downstream);
    assert.equal(baseline.status, 0, baseline.diagnostics);
    const dist = join(downstream, 'dist');
    const seed = join(temp, 'seed');
    cpSync(dist, seed, { recursive: true });
    const after = publish(2);
    assert.notEqual(before.js, after.js);
    assert.equal(before.types, after.types);

    function measure(seeded) {
        rmSync(dist, { recursive: true, force: true });
        if (seeded) cpSync(seed, dist, { recursive: true });
        const result = compile(downstream);
        if (result.status === 0) result.digest = snapshot(downstream);
        return result;
    }
    const trials = [];
    for (let i = 0; i < samples; i++) {
        // Alternate order to reduce bias from filesystem warming.
        const first = measure(i % 2 === 0);
        const second = measure(i % 2 !== 0);
        const [seeded, clean] = i % 2 === 0 ? [first, second] : [second, first];
        verifyPair(seeded, clean, false);
        trials.push({ seededMs: seeded.ms, cleanMs: clean.ms, seededEmits: seeded.emitted, cleanEmits: clean.emitted });
    }
    assert.notEqual(publish().types, after.types);
    const broken = measure(true);
    verifyPair(broken, measure(false), true);
    return { trials, identicalOutputs: true, brokenExportDiagnostics: broken.diagnostics.trim() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const samples = Number(process.argv[2] ?? 1);
    assert.ok(Number.isSafeInteger(samples) && samples > 0, 'Expected a positive sample count');
    const temp = mkdtempSync(join(tmpdir(), 'mj-compiler-reuse-'));
    try {
        console.log(JSON.stringify(pilot(temp, samples), null, 2));
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}
