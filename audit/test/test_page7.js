// 7回目の検証ページの動作確認。マイクを「本物のギターの録音から組んだ場面」に差し替える
const puppeteer = require('puppeteer-core'), http = require('http'), fs = require('fs'), path = require('path');
const APP = '/home/claude/guitar-judge'; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [wav, mode, secs] = [process.argv[2], process.argv[3] || 'A', +(process.argv[4] || 17)];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => { const f = path.join(APP, req.url.split('?')[0]); if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'text/plain' }); res.end(fs.readFileSync(f)); }).listen(8775, async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', protocolTimeout: 600000, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(__dirname, 'real/out', wav)}%noloop`] });
  const page = await browser.newPage(); await page.setViewport({ width: 1180, height: 740 });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 120)); });
  await page.setRequestInterception(true); page.on('request', (rq) => (rq.url().startsWith('http://localhost:8775') ? rq.continue() : rq.abort()));
  await page.goto('http://localhost:8775/test.html', { waitUntil: 'load' });
  if (mode === 'A') {
    await page.click('#btn-start'); const seen = [];
    for (let i = 0; i < secs * 4; i++) { await sleep(250); const t = await page.$eval('#note', (e) => e.textContent); if (seen[seen.length - 1] !== t) seen.push(t); }
    await page.click('#btn-end'); await sleep(200);
    console.log('大きな表示の移り変わり:', seen.join(' → '));
    console.log(await page.$eval('#f-eval', (e) => e.textContent));
    await page.screenshot({ path: 'test/out/test7.png', fullPage: true });
  } else {
    await page.click('#btn-rec'); await sleep(secs * 1000); await page.click('#btn-analyze');
    const t0 = Date.now(); let last = '';
    for (;;) { await sleep(3000); const t = await page.$eval('#f-bp', (e) => e.textContent).catch(() => '(応答なし)'); if (t !== last) { console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)}秒: ${t.slice(0, 60)}`); last = t; } if (/読み取れた|失敗|短すぎ/.test(t) || Date.now() - t0 > 280000) break; }
    console.log(await page.$eval('#f-bp', (e) => e.textContent));
    console.log('一覧:', (await page.$$eval('#bp-list li', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ')))).join(' | '));
  }
  const rep = (await page.$eval('#report', (e) => e.value)).split('\n');
  console.log(rep.filter((l) => /^A: |^B\(/.test(l)).join('\n'));
  const small = await page.evaluate(() => [...document.querySelectorAll('button,textarea,.choices label')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 44).length);
  console.log('44px未満:', small, '| 横あふれ:', await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), '| エラー:', errors.join(';') || 'なし');
  await browser.close(); server.close();
});
