// 本体の通し確認。YouTube は仮のプレーヤー、マイクは録音ファイルに差し替える。
// 使い方: node test/main_app.js <シナリオ名>
const puppeteer = require('puppeteer-core'), http = require('http'), fs = require('fs'), path = require('path');
const APP = '/home/claude/guitar-judge';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOCK = `
window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, CUED: 5 }, Player: function (id, o) {
  let state = 5, rate = 1, base = 0, at = 0, muted = false; const self = this; window.__yt = this; this.log = [];
  const now = () => (state === 1 ? base + (performance.now() - at) / 1000 * rate : base);
  const set = (s) => { state = s; o.events.onStateChange({ data: s }); };
  this.playVideo = () => { self.log.push('play@' + base.toFixed(2) + (muted ? ' muted' : '')); setTimeout(() => { at = performance.now(); set(1); }, 300); };
  this.pauseVideo = () => { base = now(); set(2); };
  this.stopVideo = () => { base = 0; set(5); };
  this.seekTo = (t) => { base = t; at = performance.now(); };
  this.cueVideoById = () => { base = 0; set(5); };
  this.getCurrentTime = () => Math.floor(now() * 4) / 4;   /* 実物と同じく、少し古い値を返す */
  this.mute = () => { muted = true; }; this.unMute = () => { muted = false; }; this.isMuted = () => muted;
  this.setPlaybackRate = (r) => { base = now(); at = performance.now(); rate = r; }; this.getPlaybackRate = () => rate;
  this.getPlayerState = () => state;
  this.userTap = () => self.playVideo();
  this.clock = () => ({ v: now(), perf: performance.now(), rate, running: state === 1 });
  setTimeout(() => o.events.onReady({ target: self }), 100);
} };
setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(), 50);`;

// マイクを差し替える。録音を、画面の時計(動画なら仮プレーヤーの時刻)に合わせて流す「演奏者」役。
// vAtWavZero: 録音の 0 秒目を、画面の時計の何秒目に合わせるか
const FAKE_MIC = `
(() => {
  let ctx, dest; const bufs = {};
  navigator.mediaDevices.getUserMedia = async () => { ctx = ctx || new AudioContext(); if (ctx.state === 'suspended') await ctx.resume(); dest = ctx.createMediaStreamDestination(); const o = ctx.createConstantSource(); o.offset.value = 0; o.connect(dest); o.start(); window.__micOpen = (window.__micOpen || 0) + 1; return dest.stream; };
  window.__load = async (name) => { ctx = ctx || new AudioContext(); bufs[name] = await ctx.decodeAudioData(await (await fetch('/wav/' + name)).arrayBuffer()); };
  window.__perform = (name, vAtWavZero, video) => new Promise((res) => {
    const clock = () => (video ? window.__yt.clock() : { v: GT_DEBUG.now(), perf: performance.now(), rate: GT_DEBUG.rate(), running: GT_DEBUG.playing() });
    (function poll() {
      const c = clock();
      if (!c.running || !dest) { requestAnimationFrame(poll); return; }
      const perfZero = c.perf + (vAtWavZero - c.v) / c.rate * 1000;
      const ts = ctx.getOutputTimestamp();
      let when = ts.contextTime + (perfZero - ts.performanceTime) / 1000, offset = 0;
      const min = ctx.currentTime + 0.03;
      if (when < min) { offset = min - when; when = min; }
      const src = ctx.createBufferSource(); src.buffer = bufs[name]; src.connect(dest); src.start(when, offset);
      res({ offset });
    })();
  });
})();`;
async function open(wav, opts = {}) {
  const args = ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args });
  const page = await browser.newPage();
  await page.setViewport({ width: opts.w || 1180, height: opts.h || 740, deviceScaleFactor: 1 });
  if (opts.dark) await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setRequestInterception(true);
  page.on('request', (rq) => { const u = rq.url(); if (u.startsWith('http://localhost:8771')) rq.continue(); else if (u.includes('youtube.com/iframe_api')) rq.respond({ status: 200, contentType: 'text/javascript', body: MOCK }); else rq.abort(); });
  if (opts.seed) await page.evaluateOnNewDocument((s) => { if (!localStorage.getItem('guitar-judge.data')) localStorage.setItem('guitar-judge.data', s); }, JSON.stringify(opts.seed));
  if (wav) await page.evaluateOnNewDocument(FAKE_MIC);
  await page.goto('http://localhost:8771/index.html', { waitUntil: 'load' });
  if (wav) await page.evaluate((w) => window.__load(w), wav);
  return { browser, page, errors };
}
const lastDt = async (page) => { const d = await db(page); const r = d.songs.find((s) => s.id === d.currentId).runs; return r.length ? r[r.length - 1].dt + 'ms' : '-'; };
const result = (page) => page.evaluate(() => ({ total: document.getElementById('r-total').textContent, hit: document.getElementById('r-hit').textContent, miss: document.getElementById('r-miss').textContent, dt: document.getElementById('r-dt').textContent, combo: document.getElementById('r-combo').textContent }));
const waitResult = (page, ms) => page.waitForFunction(() => document.getElementById('result').classList.contains('show'), { timeout: ms });
const db = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('guitar-judge.data')));
const text = (page, sel) => page.$eval(sel, (e) => e.textContent);
// 曲を足す。譜面はアプリ内のサンプルを「譜面データをコピー」の形にして使う
async function addSong(page, url, title) {
  await page.evaluate((u, t) => {
    const s = GT_SCORE.sampleScore();
    document.getElementById('ta-score').value = JSON.stringify({ title: 'よろこびの歌', source: { kind: 'screenshot', pages: 2, url: u }, settings: s.settings, notes: s.notes });
    document.getElementById('in-url').value = u; document.getElementById('in-title').value = t || '';
  }, url, title);
  await page.click('#btn-add');
  await sleep(400);
}

const S = {
  // 動画なし・サンプル曲を等速で採点
  async plain() {
    const { browser, page, errors } = await open('m3_80.wav');
    await page.click('#btn-judge'); page.evaluate(() => window.__perform('m3_80.wav', -3, false));
    await sleep(1500); const count = await page.evaluate(() => document.getElementById('btn-judge').textContent);
    await page.screenshot({ path: 'test/out/main_count.png' });
    await waitResult(page, 25000);
    const r = await result(page), d = await db(page);
    await page.screenshot({ path: 'test/out/main_result.png' });
    console.log('[動画なし 等速]', JSON.stringify(r), '平均のずれ', await lastDt(page), '| ボタン:', count, '| 保存された採点:', d.songs[0].runs.length, '| エラー:', errors.join(';') || 'なし');
    await browser.close();
  },
  // わざと間違えた演奏(5番目を抜かす、3番目を半音上、15番目を全音下)
  async err() {
    const { browser, page, errors } = await open('m3_err.wav');
    await page.click('#btn-judge'); page.evaluate(() => window.__perform('m3_err.wav', -3, false)); await waitResult(page, 25000);
    const r = await result(page), d = await db(page);
    const names = d.songs[0].runs[0].miss.map((i) => { const n = d.songs[0].notes[i]; return Math.round(n.t / 0.1875) + ':' + n.midi; });
    console.log('[間違い入り]', JSON.stringify(r), '| 外した音(拍位置:音の高さ):', names.join(' '), '(仕込み: 0:48 を抜かす / 8:65 を半音上 / 40:62 を全音下)', '| エラー:', errors.join(';') || 'なし');
    await browser.close();
  },
  // 速さ 75% で採点(演奏は BPM60)
  async slow() {
    const { browser, page, errors } = await open('m3_60.wav');
    await page.select('#sel-rate', '0.75');
    await page.click('#btn-judge'); page.evaluate(() => window.__perform('m3_60.wav', -3 * 0.75, false)); await waitResult(page, 30000);
    console.log('[速さ75%]', JSON.stringify(await result(page)), '平均のずれ', await lastDt(page), '| エラー:', errors.join(';') || 'なし');
    await browser.close();
  },
  // 動画つき: 曲の追加 → 最初のタップの案内 → 手で合わせる → 消音で採点
  async video() {
    const { browser, page, errors } = await open('v33_80.wav');
    await addSong(page, 'https://www.youtube.com/watch?v=abcdefghijk', '');
    console.log('[動画つき] 曲名:', await text(page, '#song-title'), '| 出典:', await text(page, '#song-src'));
    await sleep(300);
    await page.click('#btn-judge'); await sleep(200);
    console.log('  タップ前に採点を押した時:', await text(page, '#st-main'));
    await page.evaluate(() => window.__yt.userTap()); await sleep(600);
    await page.evaluate(() => { window.__yt.pauseVideo(); window.__yt.seekTo(5); }); await sleep(300);
    await page.click('#btn-here'); await sleep(200);
    console.log('  手で合わせる:', await text(page, '#st-sync'));
    await page.evaluate(() => { window.__yt.log.length = 0; });
    await page.click('#btn-judge'); page.evaluate(() => window.__perform('v33_80.wav', 5 - 3.3, true));
    await sleep(2500); await page.screenshot({ path: 'test/out/main_video_playing.png' });
    await waitResult(page, 25000);
    const log = await page.evaluate(() => ({ log: window.__yt.log, muted: window.__yt.isMuted(), state: window.__yt.getPlayerState() }));
    console.log('  採点:', JSON.stringify(await result(page)), '平均のずれ', await lastDt(page), '| 再生の呼び出し:', log.log.join(', '), '| 終了後 消音:', log.muted, '状態:', log.state, '| エラー:', errors.join(';') || 'なし');
    await browser.close();
  },
  // 自動で合わせる: 動画の音(=録音)をマイクで聴いて各音の時刻を記録
  async sync() {
    const { browser, page, errors } = await open('ok80.wav');
    await addSong(page, 'https://youtu.be/abcdefghijk', 'テスト曲');
    await page.evaluate(() => window.__yt.userTap()); await sleep(600);
    await page.evaluate(() => window.__yt.pauseVideo());
    await page.click('#btn-auto'); page.evaluate(() => window.__perform('ok80.wav', 0, true));
    await page.waitForFunction(() => /合わせました|足りません/.test(document.getElementById('st-sync').textContent), { timeout: 30000 });
    const d = await db(page), a = d.songs[0].sync.anchors;
    console.log('[自動で合わせる]', await text(page, '#st-sync'));
    console.log('  記録:', a.length, 'か所 | 最初:', JSON.stringify(a[0]), '最後:', JSON.stringify(a[a.length - 1]), '(正解: 動画の1.00秒〜11.50秒)', '| エラー:', errors.join(';') || 'なし');
    await browser.close();
  },
  // パート: 区切る → パート2だけ採点 → 名前を変える → 再読み込みで残る
  async parts() {
    const { browser, page, errors } = await open('p2_80.wav');
    await page.evaluate(() => { const c = document.getElementById('lane'); const r = c.getBoundingClientRect(); const ev = (t, x) => c.dispatchEvent(new PointerEvent(t, { clientX: x, clientY: r.top + 50, pointerId: 1, bubbles: true })); ev('pointerdown', r.left + 800); ev('pointermove', r.left + 800 - 6 * 110); ev('pointerup', r.left + 800 - 6 * 110); });
    await sleep(100);
    await page.click('#btn-split'); await sleep(100);
    console.log('[パート]', await text(page, '#st-parts'), '| チップ:', await page.$$eval('#part-chips .chip', (e) => e.map((x) => x.textContent + (x.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(' / ')));
    await page.evaluate(() => [...document.querySelectorAll('#part-chips .chip')].find((c) => c.textContent === 'パート2').click()); await sleep(100);
    await page.click('#btn-judge'); page.evaluate(() => window.__perform('p2_80.wav', 6 - 3, false)); await waitResult(page, 20000);
    const r = await result(page); r.dt2 = await lastDt(page);
    await page.evaluate(() => { const i = document.querySelectorAll('#part-list input')[1]; i.value = 'サビ'; i.dispatchEvent(new Event('change')); });
    await page.reload({ waitUntil: 'load' }); await sleep(300);
    const d = await db(page);
    console.log('  パート2だけ採点:', JSON.stringify(r), '| 再読み込み後のチップ:', await page.$$eval('#part-chips .chip', (e) => e.map((x) => x.textContent + (x.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(' / ')), '| 記録した範囲(音の番号):', JSON.stringify(d.songs[0].runs[0].ids), '| エラー:', errors.join(';') || 'なし');
    await browser.close();
  },
  // 履歴から苦手を出す、曲一覧、書き出し・読み込み、見た目の検査
  async ui() {
    const ST = require(APP + '/store.js');
    const mk = (miss, late) => ({ at: Date.now(), rate: 1, ids: [0, 22], n: 23, hit: 23 - miss.length, total: 80, miss, early: [], late, weak: [] });
    const seed = ST.empty();
    const song = { id: 's1', title: 'よろこびの歌(履歴あり)', url: '', videoId: null, source: { kind: 'sample' }, settings: { bpm: 80, offset: 0, beats: 4, tuning: 'standard', capo: 0 }, notes: null, parts: [{ name: '前半', s: 0 }, { name: '後半', s: 6 }], runs: [mk([2, 3], [14, 15, 16]), mk([2], [14, 15, 16]), mk([2, 3], [14, 16]), mk([3], [15, 16])] };
    const { browser, page, errors } = await open(null, { seedLater: true });
    await page.evaluate((s) => { s.notes = GT_SCORE.sampleScore().notes; const d = { v: 1, songs: [s], currentId: 's1', settings: { lat: 0, micLabel: '' } }; localStorage.setItem('guitar-judge.data', JSON.stringify(d)); }, song);
    await page.reload({ waitUntil: 'load' }); await sleep(300);
    console.log('[苦手の表示]', await page.$$eval('#weak-list li .grow', (e) => e.map((x) => x.textContent).join(' / ')), '|', await text(page, '#weak-note'));
    console.log('  画面に回数の数字が出ていないか:', await page.$eval('#weak-list', (e) => (/\d+\s*回|\d+\/\d+/.test(e.textContent) ? '出ている(NG)' : '出ていない')));
    await page.evaluate(() => [...document.querySelectorAll('#weak-list .btn')][0].click()); await sleep(100);
    console.log('  「ここを練習」後:', await page.$$eval('#part-chips .chip', (e) => e.map((x) => x.textContent + (x.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(' / ')), '| 繰り返す:', await page.$eval('#chk-loop', (e) => e.checked));
    await addSong(page, '', '動画なしの曲'); 
    console.log('  曲一覧:', await page.$$eval('#song-list .song', (e) => e.map((x) => x.textContent + (x.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(' | ')));
    await page.evaluate(() => { document.getElementById('ta-score').value = '{"notes":[]}'; document.getElementById('btn-add').click(); });
    console.log('  空の譜面データ:', await text(page, '#st-songs'));
    await page.click('#btn-export'); await sleep(100);
    const exported = await page.$eval('#ta-data', (e) => e.value);
    await page.evaluate(() => localStorage.clear()); await page.reload({ waitUntil: 'load' }); await sleep(200);
    await page.evaluate((t) => { document.getElementById('ta-data').value = t; }, exported);
    await page.click('#btn-import'); await sleep(100); await page.click('#btn-import'); await sleep(300);
    console.log('  書き出し', exported.length, '文字 → 消して読み込み:', await text(page, '#st-data'), '| 曲数:', (await db(page)).songs.length);
    // 見た目の検査
    for (const [w, h] of [[1180, 740], [1366, 944], [1024, 690], [839, 1000], [600, 900]]) {
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 }); await sleep(150);
      const m = await page.evaluate(() => {
        scrollTo(0, 0); const small = [...document.querySelectorAll('button,select,input,textarea,label.check')].filter((e) => e.offsetParent && !e.closest('label.check input') && (e.getBoundingClientRect().height < 44 || (e.tagName === 'BUTTON' && e.getBoundingClientRect().width < 44))).map((e) => e.id || e.textContent.slice(0, 8));
        const lane = document.getElementById('lane').getBoundingClientRect();
        return { small, overflow: document.documentElement.scrollWidth > innerWidth, laneBottom: Math.round(lane.bottom), vh: innerHeight, video: Math.round(document.getElementById('player-wrap').getBoundingClientRect().width) };
      });
      console.log(`  ${w}×${h}: 44px未満 ${m.small.length ? m.small.join(',') : 'なし'} | 横あふれ ${m.overflow ? 'あり' : 'なし'} | 動画の幅 ${m.video} | レーン下端 ${m.laneBottom}/${m.vh}`);
    }
    await page.setViewport({ width: 1180, height: 740, deviceScaleFactor: 2 });
    const sizes = await page.evaluate(() => { const s = new Set(), w = new Set(), f = new Set(); for (const e of document.querySelectorAll('body *')) { if (!e.offsetParent || !e.textContent.trim()) continue; const c = getComputedStyle(e); s.add(c.fontSize); w.add(c.fontWeight); f.add(c.fontFamily.split(',')[0]); } return { s: [...s].sort(), w: [...w].sort(), f: [...f] }; });
    console.log('  文字サイズ:', sizes.s.join(' '), '| 太さ:', sizes.w.join(' '), '| 書体:', sizes.f.join(' '), '| h1の数:', await page.$$eval('h1', (e) => e.length));
    await page.screenshot({ path: 'test/out/main_light.png' });
    await page.screenshot({ path: 'test/out/main_light_full.png', fullPage: true });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await sleep(200);
    await page.screenshot({ path: 'test/out/main_dark_full.png', fullPage: true });
    console.log('  エラー:', errors.join(';') || 'なし');
    await browser.close();
  }
};
const server = http.createServer((req, res) => { const u = req.url.split('?')[0]; const f = u.startsWith('/wav/') ? path.join(__dirname, 'out', u.slice(5)) : path.join(APP, u); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'text/javascript' }); res.end(fs.readFileSync(f)); }).listen(8771, async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(S);
  for (const n of names) { try { await S[n](); } catch (e) { console.log(`[${n}] 失敗:`, e.message.split('\n')[0]); } }
  server.close(); process.exit(0);
});
