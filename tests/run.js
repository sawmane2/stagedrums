// npm test [names…] — start the app on :8099, run the browser tests one at a time, summarise.
// e.g. `npm test countin leadin` runs test-countin.js and test-leadin.js. Needs local/audio/.
const { spawn, execFileSync } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const want = process.argv.slice(2);
const SLOW = ['test-all.js'];   // plays every song: only when asked for by name
let files = fs.readdirSync(__dirname).filter(f => /^test-.*\.js$/.test(f)).sort();
files = want.length ? files.filter(f => want.some(w => f === w || f === `test-${w}.js` || f === `${w}.js`)) : files.filter(f => !SLOW.includes(f));
if (!files.length) { console.log('No tests match ' + want.join(' ')); process.exit(1); }
const up = () => new Promise(r => http.get('http://localhost:8099/version.json', res => { res.resume(); r(res.statusCode === 200); }).on('error', () => r(false)));
(async () => {
  let server = null;
  if (!(await up())) {
    server = spawn(process.execPath, ['server.js', '8099'], { cwd: ROOT, stdio: 'ignore' });
    for (let i = 0; i < 50 && !(await up()); i++) await new Promise(r => setTimeout(r, 200));
    if (!(await up())) { console.log('The app server did not start on port 8099.'); server.kill(); process.exit(1); }
  }
  const results = [];
  for (const f of files) {
    const t0 = Date.now(); let out = '', code = 0;
    try { out = execFileSync(process.execPath, [path.join(__dirname, f)], { cwd: __dirname, encoding: 'utf8', timeout: 15 * 60e3, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { out = (e.stdout || '') + (e.stderr || ''); code = e.status ?? 1; }
    const lines = out.split('\n');
    const fails = lines.filter(l => /^FAIL\b|PAGEERROR|Error:/.test(l));
    const passes = lines.filter(l => /^PASS\b/.test(l)).length;
    const ok = code === 0 && !fails.length;
    results.push({ f, ok, passes, fails, secs: Math.round((Date.now() - t0) / 1000) });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${f.padEnd(30)} ${String(passes).padStart(3)} passed${fails.length ? `, ${fails.length} failed` : ''}  (${Math.round((Date.now() - t0) / 1000)} s)`);
    for (const l of fails.slice(0, 8)) console.log('        ' + l.trim());
    if (process.env.VERBOSE) console.log(out);
  }
  if (server) server.kill();
  const bad = results.filter(r => !r.ok);
  console.log(`\n${results.length - bad.length} of ${results.length} test files passed.`);
  process.exit(bad.length ? 1 : 0);
})();
