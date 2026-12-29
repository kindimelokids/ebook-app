import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('tsc checks every suite under tests/, so a type error there cannot pass tsc or next build', () => {
    const r = spawnSync('npx', ['tsc', '--listFilesOnly'], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const files = r.stdout.split('\n').map((f) => f.trim());
    for (const f of ['tests/f02-quote/support.ts', 'tests/f02-pay/support.ts']) {
        assert.ok(files.some((p) => p.endsWith('/' + f)), `${f} is not in tsconfig.json's include`);
    }
});
