// Turns a `npm test` log into GitHub annotations, which the public API serves without a login:
//   node .github/ci-report.mjs <log-file>
// One notice with the test counts, and one error per failed test with its file, line, name and first error.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const data = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = (s) => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

export function report(log) {
  const lines = log.split(/\r?\n/);
  const out = [];
  const count = (name) => {
    const hit = lines.filter((l) => l.startsWith(`ℹ ${name} `)).pop();
    return hit ? hit.slice(`ℹ ${name} `.length).trim() : null;
  };
  const counts = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map((n) => [n, count(n)]);
  if (counts.some(([, v]) => v === null)) {
    return ['::error title=Test counts::no test summary in the log'];
  }
  const pending = lines.find((l) => l.startsWith('tests/PENDING: skipping '));
  let msg = counts.map(([n, v]) => `${n} ${v}`).join(', ');
  if (pending) msg += `; PENDING: ${pending.slice('tests/PENDING: skipping '.length)}`;
  out.push(`::notice title=${prop('Test counts')}::${data(msg)}`);

  const at = lines.indexOf('✖ failing tests:');
  if (at >= 0) {
    let where = '';
    for (let i = at + 1; i < lines.length; i++) {
      const loc = /^test at (.+):(\d+):\d+$/.exec(lines[i]);
      if (loc) where = `file=${prop(loc[1])},line=${loc[2]},`;
      if (!lines[i].startsWith('✖ ')) continue;
      const name = lines[i].slice(2).replace(/ \([0-9.]+ms\)$/, '');
      let first = '';
      for (let j = i + 1; j < lines.length && !lines[j].startsWith('test at '); j++) {
        if (lines[j].trim()) { first = lines[j].trim(); break; }
      }
      out.push(`::error ${where}title=${prop(`Failed test: ${name}`)}::${data(first || 'no error text')}`);
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = report(readFileSync(process.argv[2], 'utf8'));
  console.log(out.join('\n'));
}
