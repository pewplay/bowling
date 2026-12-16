// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// bowling online relay, finto Firebase semantica RTDB vera, diretto off.
// --repro: si ferma dopo il primo frame host + tentativo ospite.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const REPRO = process.argv.includes('--repro');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 700, height: 440 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('bowling:muted', '1'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2500);

  const dom = p => p.evaluate(() => ({
    turn: document.getElementById('hud-turn').textContent,
    score: document.getElementById('hud-score').textContent,
    frame: document.getElementById('hud-frame').textContent,
    result: document.getElementById('result').textContent,
    hint: document.getElementById('hint').textContent,
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    panelText: document.getElementById('ov-text').textContent,
    panelPrimary: document.getElementById('ov-primary').textContent,
  }));
  async function throwBall(p) {
    await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await p.keyboard.press(' ');
  }

  console.log('join HOST', JSON.stringify(await dom(host)));
  console.log('join GUEST', JSON.stringify(await dom(guest)));
  console.log('errors at join', logs.length); logs.slice(0, 5).forEach(l => console.log(l));

  async function playMatch(label, timeoutMs, maxThrows) {
    const t0 = Date.now();
    let throws = 0, lastKey = '', lastThrowAt = 0;
    while (Date.now() - t0 < timeoutMs) {
      const h = await dom(host), g = await dom(guest);
      if (h.panel && g.panel && /(win|drawn game)/.test(h.panelText + g.panelText)) {
        console.log(label, 'ms', Date.now() - t0, 'throws', throws);
        console.log(label, 'HOST', JSON.stringify(h));
        console.log(label, 'GUEST', JSON.stringify(g));
        return { h, g, throws };
      }
      if (maxThrows && throws >= maxThrows) {
        console.log(label, 'repro stop after', throws, 'throws');
        console.log(label, 'HOST', JSON.stringify(h));
        console.log(label, 'GUEST', JSON.stringify(g));
        return { h, g, throws, repro: true };
      }
      const key = h.frame + '|' + h.turn + '|' + g.frame + '|' + g.turn;
      const hostTurn = /You to bowl/.test(h.turn), guestTurn = /You to bowl/.test(g.turn);
      if ((hostTurn || guestTurn) && Date.now() - lastThrowAt > 1200) {
        // same frame/ball state seen again after a throw attempt = retry guard
        await throwBall(hostTurn ? host : guest);
        throws++; lastThrowAt = Date.now(); lastKey = key;
        if (throws % 10 === 0) console.log(label, 'throw', throws, 'HOST', h.score, h.frame, '|| GUEST', g.score, g.frame, 'errors', logs.length);
        await sleep(900);
      }
      await sleep(300);
    }
    console.log(label, 'TIMEOUT throws', throws, JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  if (REPRO) {
    const r = await playMatch('repro', 120000, 4);
    console.log('ERRORS', logs.length);
    logs.slice(0, 10).forEach(l => console.log(l));
    await browser.close(); server.close();
    process.exit(0);
  }

  const m1 = await playMatch('match1', 900000);
  let m2 = null, rematchStarted = false;
  if (m1) {
    await guest.click('#ov-primary'); // guest accepts first
    await sleep(800);
    const gWait = await dom(guest);
    console.log('rematch guest waiting panel:', gWait.panel, '|', gWait.panelText);
    await host.click('#ov-primary');
    for (let i = 0; i < 60 && !rematchStarted; i++) {
      const h = await dom(host), g = await dom(guest);
      rematchStarted = !h.panel && !g.panel && /Frame 1 · ball 1/.test(h.frame) && /Frame 1 · ball 1/.test(g.frame)
        && /You 0/.test(h.score) && /Rival 0/.test(h.score)
        && /You to bowl/.test(g.turn) && /Rival bowling/.test(h.turn);
      if (!rematchStarted) await sleep(300);
    }
    console.log('rematch started (frame1, 0-0, guest bowls first):', rematchStarted,
      JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    if (rematchStarted) m2 = await playMatch('match2', 900000);
  }

  const nums = s => (s.match(/\d+/g) || []).map(Number);
  const mirrored = m => m && JSON.stringify(nums(m.h.score)) === JSON.stringify(nums(m.g.score));
  const ok = !!(m1 && m2 && rematchStarted && mirrored(m1) && mirrored(m2));
  console.log('mirrored complete:', ok, 'm1 scores', m1 && nums(m1.h.score), 'm2 scores', m2 && nums(m2.h.score));
  console.log('ERRORS', logs.length);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && logs.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
