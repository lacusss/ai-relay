'use strict';
// Build dist/ai-relay.exe: one file, no Node.js needed on the user's PC.
// 1. Bundle bin/ + src/ + package.json into one script (tiny module map; no deps).
// 2. node --build-sea turns it into a copy of node.exe with the script inside.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });

const mods = {};
const add = rel => { mods[rel] = fs.readFileSync(path.join(root, rel), 'utf8'); };
add('bin/ai-relay.js');
for (const f of fs.readdirSync(path.join(root, 'src'))) if (f.endsWith('.js')) add('src/' + f);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

let out = `'use strict';
const __mods = {};
const __cache = {};
const __path = require('path');
function __req(from, spec) {
  if (!spec.startsWith('.')) return require(spec);
  let rel = __path.posix.normalize(__path.posix.join(__path.posix.dirname(from), spec));
  if (rel === 'package.json') return ${JSON.stringify({ name: pkg.name, version: pkg.version })};
  if (!rel.endsWith('.js')) rel += '.js';
  if (__cache[rel]) return __cache[rel].exports;
  const m = { exports: {} };
  __cache[rel] = m;
  __mods[rel](m, m.exports, s => __req(rel, s), __path.dirname(process.execPath));
  return m.exports;
}
`;
for (const [rel, src] of Object.entries(mods)) {
  const body = src.replace(/^#!.*\n/, '');
  out += `__mods[${JSON.stringify(rel)}] = function (module, exports, require, __dirname) {\n${body}\n};\n`;
}
out += `__req('', './bin/ai-relay.js');\n`;
const bundle = path.join(dist, 'bundle.js');
fs.writeFileSync(bundle, out);

const exe = path.join(dist, process.platform === 'win32' ? 'ai-relay.exe' : 'ai-relay');
const seaConfig = path.join(dist, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({
  main: bundle, output: exe, disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false,
}, null, 2));
execFileSync(process.execPath, ['--build-sea', seaConfig], { stdio: 'inherit' });
console.log('Built', exe, Math.round(fs.statSync(exe).size / 1e6) + ' MB');
