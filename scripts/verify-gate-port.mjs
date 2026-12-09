// Verify the studio's ported pattern list is IDENTICAL to the canonical
// source list, in text and in order. Run: node scripts/verify-gate-port.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CANONICAL = 'C:\\STUDIO-4070TI\\her-mes\\mcp\\uncensored_local_studio\\server.py';

function pythonPatterns(file) {
  // Python parses its own list: one element may be written as two adjacent
  // string literals, so a text scan of the source would count it wrongly.
  const script = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("srv", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec)',
    'sys.modules["srv"] = m',
    'spec.loader.exec_module(m)',
    'print(json.dumps(m.AMBIGUOUS_AGE_PATTERNS))',
  ].join('\n');
  const out = execFileSync('uv', ['run', '--with', 'mcp', 'python', '-c', script, file], { encoding: 'utf8' });
  return JSON.parse(out);
}

function tsPatterns(file) {
  const text = readFileSync(file, 'utf8');
  const block = text.match(/STUDIO_AMBIGUOUS_AGE_PATTERNS[^=]*=\s*\[([\s\S]*?)\];/);
  if (!block) throw new Error('ported list not found');
  // Line comments are stripped first: a bare "//" would otherwise read as an
  // empty regex literal.
  const body = block[1].replace(/^\s*\/\/.*$/gm, '');
  // Regex literals only: /pattern/flags
  return [...body.matchAll(/\/((?:\\.|[^/\\])*)\//g)].map((m) => m[1]);
}

const py = pythonPatterns(CANONICAL);
const ts = tsPatterns(path.join(REPO, 'src', 'lib', 'studio-gates.ts'));

console.log(`canonical patterns: ${py.length}`);
console.log(`ported patterns:    ${ts.length}`);

let diffs = 0;
for (let i = 0; i < Math.max(py.length, ts.length); i += 1) {
  if (py[i] !== ts[i]) {
    diffs += 1;
    console.log(`MISMATCH [${i}] canonical=${JSON.stringify(py[i])} ported=${JSON.stringify(ts[i])}`);
  }
}
if (diffs === 0) {
  console.log('IDENTICAL: the ported list matches the canonical list in text and order.');
} else {
  console.log(`${diffs} mismatch(es) — the port has drifted.`);
  process.exitCode = 1;
}
