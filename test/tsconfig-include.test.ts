import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Run `tsc --listFilesOnly -p <config>` and return the files it lists. */
function listed(config: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
        const child = spawn('npx', ['tsc', '--listFilesOnly', '-p', config], { cwd: root });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('error', reject);
        child.on('close', (status) => {
            if (status !== 0) reject(new Error(err || out));
            else resolve(out.split('\n').map((f) => f.trim()).filter(Boolean));
        });
    });
}

/** Every .ts and .tsx file under tests/, found by listing the folder: no suite name is written here. */
function suiteFiles(): string[] {
    return readdirSync(join(root, 'tests'), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
        .map((f) => 'tests/' + f.split(sep).join('/'))
        .sort();
}

/** The files under tests/ that tsc does not list. */
function missing(files: string[]): string[] {
    const seen = new Set(files);
    return suiteFiles().filter((f) => !seen.has(join(root, f).split(sep).join('/')));
}

/** A scratch config beside nothing of ours: it extends the real one and replaces include and exclude. */
function scratch(include: string[], exclude: string[]): { config: string; done: () => void } {
    const dir = mkdtempSync(join(tmpdir(), 'tsconfig-guard-'));
    const config = join(dir, 'tsconfig.json');
    const abs = (g: string) => join(root, g);
    writeFileSync(
        config,
        JSON.stringify({
            extends: join(root, 'tsconfig.json'),
            compilerOptions: { incremental: false },
            include: include.map(abs),
            exclude: exclude.map(abs),
        }),
    );
    return { config, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const base = ['next-env.d.ts', 'src/**/*.ts', 'src/**/*.tsx', 'test/**/*.ts', 'tests/**/*.ts'];
const out = ['node_modules', 'demo'];

test('the guard finds the suites by listing tests/, and finds some', () => {
    const files = suiteFiles();
    assert.ok(files.length > 0, 'no .ts file under tests/');
    assert.ok(files.some((f) => f.endsWith('.test.ts')), 'no test file under tests/');
    assert.ok(files.some((f) => f.includes('/helpers/')), 'no helper under tests/');
});

test('tsc checks every .ts file of every suite under tests/, so a type error there cannot pass tsc or next build', async () => {
    assert.deepEqual(missing(await listed(join(root, 'tsconfig.json'))), [], "tsconfig.json's include leaves these out");
});

test('the guard fails when tsc is narrowed away from a suite file', async (t) => {
    const cases: Array<[string, string[], string[]]> = [
        ['*.test.ts excluded', base, [...out, 'tests/**/*.test.ts']],
        ['include narrowed to tests/*/support.ts', [...base.slice(0, 4), 'tests/*/support.ts'], out],
        ['include narrowed to tests/f02-*/*.ts', [...base.slice(0, 4), 'tests/f02-*/*.ts'], out],
    ];
    await Promise.all(
        cases.map(async ([name, include, exclude]) => {
            const s = scratch(include, exclude);
            try {
                const gone = missing(await listed(s.config));
                t.diagnostic(`${name}: ${gone.length} missing`);
                assert.notEqual(gone.length, 0, `${name}: the guard did not notice`);
            } finally {
                s.done();
            }
        }),
    );
});
