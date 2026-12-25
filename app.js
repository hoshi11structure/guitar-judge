// app.js: ギター演奏判定(動画つき)。画面、動画、マイク、採点、履歴をまとめる。
// 時刻は 2 種類ある。s = 譜面上の時刻(譜面データのまま)、v = 動画の時刻(秒)。sync.anchors が両者を結ぶ。
(function () {
  'use strict';
  const D = self.GT_DSP, S = self.GT_SCORE, ST = self.GT_STORE;
  const $ = (id) => document.getElementById(id);
  const LEAD = 3;                       // 採点・再生の前に取る助走(実時間の秒)。この間に 3・2・1 を出す
  const TYPE_LABEL = { miss: 'よく外す', late: '遅れがち', early: '早くなりがち', weak: '弱くなりがち' };

  let db = ST.load();
  let song = null;
  let run = null;                       // 進行中の処理 {kind: 'listen' | 'judge' | 'sync', ...}
  const ui = { viewV: 0, results: new Map(), pops: [], count: 0, flags: new Map(), tv: [], tve: [], colors: null };

  function setStatus(id, text, kind) { const el = $(id); el.textContent = text || ''; el.className = 'status' + (kind ? ' ' + kind : ''); }
  function saveDb() { if (!ST.save(db)) setStatus('st-data', '保存できませんでした。ブラウザの保存領域がいっぱいか、保存が禁止されています。「全データを書き出す」で控えを取ってください。', 'err'); }

  // ---------- 譜面と動画の時刻の対応 ----------
  const firstS = () => (song.notes.length ? song.notes[0].t : 0);
  function anchors() {
    const a = song.sync.anchors;
    if (a && a.length >= 2) return a;
    const f = firstS();
    return [[f, 0], [f + 1, 1]];        // 未設定の間は、最初の音を動画の 0 秒に置く
  }
  function interp(a, x, from, to) {
    let i = 1;
    while (i < a.length - 1 && a[i][from] < x) i++;
    const p = a[i - 1], q = a[i];
    const span = q[from] - p[from];
    return span === 0 ? p[to] : p[to] + ((x - p[from]) * (q[to] - p[to])) / span;
  }
  const s2v = (s) => interp(anchors(), s, 0, 1);
  const v2s = (v) => interp(anchors(), v, 1, 0);
  function recache() {
    ui.tv = song.notes.map((n) => s2v(n.t));
    ui.tve = song.notes.map((n) => s2v(n.t + n.d));
  }

  // ---------- パートと練習範囲 ----------
  function partRange(i) { const p = song.parts; return [i === 0 ? -Infinity : p[i].s, i + 1 < p.length ? p[i + 1].s : Infinity]; }
  function rangeIdx() {
    const a = partRange(song.range.from)[0], b = partRange(song.range.to)[1];
    const idx = [];
    song.notes.forEach((n, i) => { if (n.string && n.t >= a - 1e-6 && n.t < b - 1e-6) idx.push(i); });
    return idx;
  }
  const partOf = (noteIdx) => { const t = song.notes[noteIdx].t; let k = 0; for (let i = 0; i < song.parts.length; i++) if (t >= song.parts[i].s - 1e-6) k = i; return k; };

  // ---------- 動画(YouTube)と内部の時計 ----------
  const yt = { player: null, ready: false, playedOnce: false, state: -1, anchor: { p: 0, v: 0 }, error: null, loading: null };
  const clock = { at: 0, base: 0, running: false };
  const rate = () => song.rate || 1;
  const hasVideo = () => !!song.videoId && yt.ready && !yt.error;

  function videoId(url) {
    const m = String(url || '').match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/);
    return m ? m[1] : null;
  }
  function loadApi() {
    if (yt.loading) return yt.loading;
    yt.loading = new Promise((res, rej) => {
      if (self.YT && self.YT.Player) { res(); return; }
      self.onYouTubeIframeAPIReady = () => res();
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { yt.loading = null; rej(new Error('api')); };
      document.head.appendChild(s);
    });
    return yt.loading;
  }
  async function loadVideo() {
    yt.error = null;
    $('player').hidden = !song.videoId;
    $('player-hint').hidden = !!song.videoId;
    if (!song.videoId) { if (yt.player && yt.player.stopVideo) yt.player.stopVideo(); return; }
    try { await loadApi(); } catch (e) { yt.error = 'api'; setStatus('st-main', '動画のプレーヤーを読み込めませんでした。通信を確かめて、ページを開き直してください。', 'err'); return; }
    if (yt.player && yt.ready) { yt.player.cueVideoById(song.videoId); return; }
    if (yt.player) return;
    const loaded = song.videoId;
    yt.player = new self.YT.Player('player', {
      videoId: song.videoId, playerVars: { playsinline: 1, rel: 0 },
      events: {
        onReady: () => { yt.ready = true; if (song.videoId && loaded !== song.videoId) yt.player.cueVideoById(song.videoId); if (!yt.playedOnce) setStatus('st-main', '最初に、動画を直接1回タップして再生してください。その後はボタンで動かせます。'); },
        onStateChange: (e) => {
          yt.state = e.data;
          if (e.data === self.YT.PlayerState.PLAYING) {
            if (!yt.playedOnce) { yt.playedOnce = true; if (!run) setStatus('st-main', ''); }
            yt.anchor = { p: performance.now(), v: safeTime() };
          }
        },
        onError: (e) => {
          yt.error = e.data;
          setStatus('st-main', e.data === 101 || e.data === 150 ? 'この動画は埋め込みが許可されていないため、ここでは再生できません。' : e.data === 100 ? 'この動画は見つかりません(削除されたか非公開です)。' : `動画を再生できません(エラー ${e.data})。`, 'err');
          if (run) stopRun(true);
        }
      }
    });
  }
  function safeTime() { try { return yt.player.getCurrentTime() || 0; } catch (e) { return yt.anchor.v; } }
  const ytPlaying = () => self.YT && yt.state === self.YT.PlayerState.PLAYING;
  // プレーヤーが返す時刻は細かく更新されないので、最後に確かめた時刻から経過時間で補う
  function ytTimeAt(perf) {
    if (!ytPlaying()) return yt.anchor.v;
    return yt.anchor.v + ((perf - yt.anchor.p) / 1000) * rate();
  }
  function ytTime() {
    const now = performance.now(), t = safeTime();
    if (!ytPlaying()) { yt.anchor = { p: now, v: t }; return t; }
    const pred = ytTimeAt(now);
    if (t > pred || Math.abs(t - pred) > 0.25) yt.anchor = { p: now, v: t };
    return ytTimeAt(now);
  }
  const tAt = (perf) => (hasVideo() ? ytTimeAt(perf) : clock.running ? clock.at + ((perf - clock.base) / 1000) * rate() : clock.at);
  const tNow = () => (hasVideo() ? ytTime() : tAt(performance.now()));
  const tPlaying = () => (hasVideo() ? ytPlaying() : clock.running);
  function tPlay(fromV, muted) {
    if (hasVideo()) {
      const v = Math.max(0, fromV);
      if (muted) yt.player.mute(); else yt.player.unMute();
      yt.player.setPlaybackRate(rate());
      yt.player.seekTo(v, true);
      yt.player.playVideo();
      yt.anchor = { p: performance.now(), v };
    } else { clock.at = fromV; clock.base = performance.now(); clock.running = true; }
  }
  function tPause() {
    if (hasVideo()) { yt.player.pauseVideo(); yt.player.unMute(); } else { clock.at = tAt(performance.now()); clock.running = false; }
  }

  // ---------- マイク ----------
  let wake = null;
  async function keepAwake(on) {
    try {
      if (on && navigator.wakeLock && !wake) wake = await navigator.wakeLock.request('screen');
      if (!on && wake) { await wake.release(); wake = null; }
    } catch (e) { wake = null; }
  }
  // マイクを開けなかった理由を、対処が分かる言葉にする
  function micMessage(e) {
    const n = (e && e.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'マイクが許可されていません。iPadの「設定」でChrome(またはSafari)のマイクをオンにし、このページを開き直して、聞かれたら「許可」を選んでください。';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'マイクが見つかりませんでした。イヤホンをつなぎ直すか外してから、もう一度押してください。';
    if (n === 'NotReadableError' || n === 'AbortError') return 'マイクをほかのアプリが使っているようです。通話や録音のアプリを閉じてから、もう一度押してください。';
    return 'マイクを使えませんでした(' + (n || (e && e.message) || '理由不明') + ')。ページを開き直してから、もう一度押してください。';
  }
  async function openMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nomic');
    const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    // マイクを止めた時に音声モードを再生専用にしているので、開く前に元へ戻す(戻さないと2回目から開けない)。
    // それでも InvalidStateError になる端末に備え、モードを「再生と録音」に変えて少し待ち、1回だけやり直す。
    const setMode = (m) => { if (navigator.audioSession) { try { navigator.audioSession.type = m; } catch (e) { /* 指定できない端末 */ } } };
    setMode('auto');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: base }); }
    catch (e) {
      if (e.name !== 'InvalidStateError') throw e;
      setMode('play-and-record');
      await new Promise((r) => setTimeout(r, 400));
      stream = await navigator.mediaDevices.getUserMedia({ audio: base });
    }
    let track = stream.getAudioTracks()[0];
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.label);
    fillMics(inputs);
    // ギターは本体のマイクで拾う。イヤホンのマイクは音が小さく、使うと動画の音も悪くなる
    const want = db.settings.micLabel;
    const target = want ? inputs.find((d) => d.label === want) : inputs.find((d) => /ipad|iphone|内蔵|built.?in|本体|macbook/i.test(d.label));
    if (target && target.label !== track.label) {
      stream.getTracks().forEach((t) => t.stop());
      stream = await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: target.deviceId } }, base) });
      track = stream.getAudioTracks()[0];
    }
    const ctx = new (self.AudioContext || self.webkitAudioContext)();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    return {
      proc, sr: ctx.sampleRate, label: track.label,
      close() {
        proc.onaudioprocess = null; src.disconnect(); proc.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
        // マイクを離したあと、音の出口をイヤホンへ戻しやすくする(使える端末だけ)
        if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; } catch (e) { /* 指定できない端末 */ } }
      }
    };
  }
  function fillMics(inputs) {
    const sel = $('sel-mic'), cur = db.settings.micLabel || '';
    sel.textContent = '';
    const add = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; if (value === cur) o.selected = true; sel.appendChild(o); };
    add('', '自動(本体のマイクを優先)');
    for (const d of inputs) add(d.label, d.label);
    if (cur && !inputs.some((d) => d.label === cur)) add(cur, cur + '(今は見つかりません)');
  }

  // ---------- TABレーン ----------
  const canvas = $('lane');
  const g = canvas.getContext('2d');
  const TOP = 44;
  const headX = () => canvas.clientWidth * 0.2;
  const pxPerV = () => 110 / rate();     // 画面上の速さは実時間でそろえる
  const rowGap = () => (canvas.clientHeight - TOP - 26) / 5;
  function readColors() {
    const cs = getComputedStyle(document.documentElement), c = (n) => cs.getPropertyValue(n).trim();
    ui.colors = { string: c('--lane-string'), text: c('--lane-text'), line: c('--lane-line'), note: c('--lane-note'), noteText: c('--lane-note-text'), hit: c('--lane-hit'), miss: c('--lane-miss'), weak: c('--lane-weak'), font: c('--font-sans') };
  }
  if (self.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); draw(); });

  function draw() {
    if (!song) return;
    if (!ui.colors) readColors();
    const col = ui.colors, dpr = self.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const PX = pxPerV(), gap = rowGap(), hx = headX();
    const y = (string) => TOP + (string - 1) * gap;
    const x = (v) => hx + (v - ui.viewV) * PX;
    const font = (w, px) => `${w} ${px}px ${col.font}`;
    g.textBaseline = 'middle';

    // パートの区切りと名前
    g.font = font(400, 12); g.textAlign = 'left';
    song.parts.forEach((p, i) => {
      const px = x(s2v(i === 0 ? firstS() : p.s));
      if (px < -200 || px > W) return;
      const inRange = i >= song.range.from && i <= song.range.to;
      g.globalAlpha = inRange ? 1 : 0.5;
      g.strokeStyle = col.text; g.lineWidth = 1; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(px, 4); g.lineTo(px, H - 4); g.stroke(); g.setLineDash([]);
      g.fillStyle = col.text; g.fillText(p.name, px + 6, 14);
    });
    g.globalAlpha = 1;
    // 弦
    g.strokeStyle = col.string; g.fillStyle = col.text; g.font = font(400, 12);
    for (let st = 1; st <= 6; st++) {
      g.lineWidth = 0.6 + st * 0.25;
      g.beginPath(); g.moveTo(0, y(st)); g.lineTo(W, y(st)); g.stroke();
      g.fillText(st + '弦', 4, y(st) - 10);
    }
    // 音符。状態は色に加えて記号(✓ × △)でも示す
    const inIdx = new Set(rangeIdx());
    g.textAlign = 'center';
    for (let i = 0; i < song.notes.length; i++) {
      const n = song.notes[i];
      const nx = x(ui.tv[i]);
      const w = Math.max(22, Math.min(ui.tve[i] - ui.tv[i], 1.2 * rate()) * PX - 3);
      if (nx + w < 0 || nx > W || !n.string) continue;
      const r = ui.results.get(n.id);
      g.globalAlpha = inIdx.has(i) ? 1 : 0.3;
      g.fillStyle = !r ? col.note : r.state === 'miss' ? col.miss : r.weak ? col.weak : col.hit;
      g.beginPath();
      if (g.roundRect) g.roundRect(nx, y(n.string) - 11, w, 22, 5); else g.rect(nx, y(n.string) - 11, w, 22);
      g.fill();
      if (n.unsure) { g.strokeStyle = col.line; g.lineWidth = 2; g.setLineDash([3, 3]); g.stroke(); g.setLineDash([]); }
      g.fillStyle = col.noteText; g.font = font(600, 14);
      g.fillText(String(n.fret), nx + 11, y(n.string) + 1);
      if (r && w >= 40) { g.font = font(600, 12); g.fillText(r.state === 'miss' ? '×' : r.weak ? '△' : '✓', nx + w - 10, y(n.string) + 1); }
      const flag = ui.flags.get(i);
      if (flag && !r) { g.fillStyle = col.weak; g.font = font(600, 12); g.fillText('▲', nx + 11, y(n.string) + 19); }
    }
    g.globalAlpha = 1;
    // 弾くタイミングの線
    g.strokeStyle = col.line; g.lineWidth = 3;
    g.beginPath(); g.moveTo(hx, TOP - 16); g.lineTo(hx, H - 6); g.stroke();
    // 判定の表示
    const now = performance.now();
    ui.pops = ui.pops.filter((p) => now - p.at < 800);
    g.font = font(600, 14); g.textAlign = 'center';
    for (const p of ui.pops) {
      const k = (now - p.at) / 800;
      g.globalAlpha = 1 - k * k;
      g.fillStyle = col[p.color];
      g.fillText(p.text, hx + 4, y(p.string) - 18 - k * 8);
    }
    g.globalAlpha = 1;
    // カウント
    if (ui.count > 0) { g.fillStyle = col.line; g.font = font(600, 72); g.fillText(String(ui.count), W / 2, H / 2 + 8); }
    g.textAlign = 'left';
  }
  self.addEventListener('resize', draw);

  // レーンを指で動かして位置を決める(止まっている時だけ)
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { if (run) return; drag = { x: e.clientX, v: ui.viewV }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || run) return;
    const last = ui.tve.length ? ui.tve[ui.tve.length - 1] : 0;
    ui.viewV = Math.max(Math.min(ui.tv[0] || 0, 0) - 1, Math.min(last, drag.v - (e.clientX - drag.x) / pxPerV()));
    draw();
  });
  canvas.addEventListener('pointerup', () => {
    if (!drag) return;
    drag = null;
    if (hasVideo() && !ytPlaying()) { yt.player.seekTo(Math.max(0, ui.viewV), true); yt.anchor = { p: performance.now(), v: Math.max(0, ui.viewV) }; }
    else if (!hasVideo()) clock.at = ui.viewV;
  });

  // ---------- 聴く ----------
  function rangeV() {
    const idx = rangeIdx();
    if (!idx.length) return null;
    return { idx, vs: ui.tv[idx[0]], ve: Math.max(...idx.map((i) => ui.tve[i])) };
  }
  function needTap() {
    if (song.videoId && !yt.ready) { setStatus('st-main', yt.error ? '動画を読み込めていません。' : '動画を読み込んでいます。少し待ってからもう一度押してください。', yt.error ? 'err' : ''); return true; }
    if (hasVideo() && !yt.playedOnce) { setStatus('st-main', '最初に、動画を直接1回タップして再生してください。その後はボタンで動かせます。'); return true; }
    return false;
  }
  function countFrom(v, vs) { return tPlaying() && v < vs ? Math.min(LEAD, Math.ceil((vs - v) / rate())) : 0; }

  function startListen() {
    stopRun();
    const rv = rangeV();
    if (!rv) { setStatus('st-main', 'この範囲には音がありません。', 'err'); return; }
    if (needTap()) return;
    ui.results = new Map(); $('result').classList.remove('show');
    const from = rv.vs - LEAD * rate();
    tPlay(from, false);
    keepAwake(true);
    $('btn-watch').textContent = '止める'; $('btn-watch').setAttribute('aria-pressed', 'true');
    setStatus('st-main', '');
    run = {
      kind: 'listen',
      step() {
        const v = tNow();
        ui.viewV = v; ui.count = countFrom(v, rv.vs);
        if (v > rv.ve + 0.4) { if ($('chk-loop').checked) tPlay(from, false); else { stopRun(); ui.viewV = rv.vs; } }
        draw();
      }
    };
  }

  // ---------- 採点 ----------
  const points = (r) => (r.state !== 'hit' ? 0 : Math.abs(r.dt) <= 0.07 ? 100 : Math.abs(r.dt) <= 0.14 ? 80 : 60);

  async function startJudge() {
    stopRun();
    const rv = rangeV();
    if (!rv) { setStatus('st-main', 'この範囲には音がありません。', 'err'); return; }
    if (needTap()) return;
    let mic;
    try { mic = await openMic(); } catch (e) { setStatus('st-main', micMessage(e), 'err'); return; }
    const k = rate(), lat = (db.settings.lat || 0) / 1000;
    const notes = rv.idx.map((i) => ({ id: song.notes[i].id, idx: i, t: ui.tv[i], midi: song.notes[i].midi, string: song.notes[i].string }));
    const an = new D.StreamAnalyzer(mic.sr);
    // 前回の「はっきり弾いた音の大きさ」を引き継ぐ(最初の音が鳴る前の物音を、弾いた音と取り違えないため)。半分から始める。
    if (db.settings.pluckRef > 0) an.pluckRef = db.settings.pluckRef * 0.5;
    const judge = new D.TempoJudge(notes, { speed: k });
    const r = run = { kind: 'judge', mic, an, judge, notes, rv, seen: new Set(), combo: 0, maxCombo: 0, p0: null, startedAt: performance.now(), k };
    judge.onChange = () => {
      ui.results = judge.results;
      for (const n of notes) {
        const res = judge.results.get(n.id);
        if (!res || r.seen.has(n.id)) continue;
        r.seen.add(n.id);
        const p = points(res);
        if (res.state === 'hit') { r.combo++; r.maxCombo = Math.max(r.maxCombo, r.combo); } else r.combo = 0;
        ui.pops.push({ at: performance.now(), string: n.string, text: res.state !== 'hit' ? '×' : p === 100 ? 'ぴったり' : res.dt > 0 ? '遅い' : '早い', color: res.state !== 'hit' ? 'miss' : p === 100 ? 'hit' : 'weak' });
      }
    };
    an.onOnset = (o, test) => {
      if (run !== r || r.p0 == null || !tPlaying()) return;   // 動画が止まっている間(読み込み待ちなど)は判定しない
      const v = tAt(r.p0 + o.t * 1000) - lat * k;
      if (v > rv.vs - 0.3 * k) judge.onset(v, test);
    };
    mic.proc.onaudioprocess = (ev) => {
      if (run !== r) return;
      const block = ev.inputBuffer.getChannelData(0);
      an.push(block);
      // マイクの時刻 0 が、画面の時計でいつに当たるか(遅れの少ない値を採る)
      const p = performance.now() - (an.total / mic.sr) * 1000;
      if (r.p0 == null) { r.p0 = p; tPlay(rv.vs - LEAD * k, true); } else if (p < r.p0) r.p0 = p;
      if (tPlaying()) judge.tick(tNow());
    };
    keepAwake(true);
    ui.results = new Map(); ui.pops = []; $('result').classList.remove('show');
    $('btn-judge').textContent = '採点を終える';
    setStatus('st-main', hasVideo() ? '採点中は動画の音を消しています。' : '');
    r.step = () => {
      const v = tNow();
      ui.viewV = v; ui.count = countFrom(v, rv.vs);
      if (judge.done && v > rv.ve + 0.4) { finishJudge(false); return; }
      if (!tPlaying() && performance.now() - r.startedAt > 8000 && v <= rv.vs - LEAD * k + 0.05) { stopRun(true); setStatus('st-main', '動画が再生されませんでした。動画を直接1回タップしてから、もう一度お試しください。', 'err'); return; }
      draw();
    };
  }

  function finishJudge(aborted) {
    const r = run;
    if (!r || r.kind !== 'judge') return;
    run = null;
    r.mic.close();
    tPause(); keepAwake(false);
    ui.count = 0;
    $('btn-judge').textContent = '採点スタート';
    if (aborted) { ui.results = new Map(); draw(); return; }
    r.judge.tick(1e9);
    const sum = D.summarize(r.notes, r.judge.results, r.judge.extra);
    ui.results = r.judge.results;
    let total = 0;
    const rec = { at: Date.now(), rate: r.k, ids: [r.notes[0].idx, r.notes[r.notes.length - 1].idx], n: r.notes.length, hit: sum.hit, dt: sum.meanDt == null ? null : Math.round(sum.meanDt * 1000), miss: [], early: [], late: [], weak: [] };
    for (const n of r.notes) {
      const res = r.judge.results.get(n.id) || { state: 'miss' };
      total += points(res);
      if (res.state !== 'hit') rec.miss.push(n.idx);
      else { if (res.dt > 0.07) rec.late.push(n.idx); else if (res.dt < -0.07) rec.early.push(n.idx); if (res.weak) rec.weak.push(n.idx); }
    }
    rec.total = Math.round(total / r.notes.length);
    if (r.an.pluckRef > 0) db.settings.pluckRef = r.an.pluckRef;
    ST.addRun(song, rec); saveDb();
    $('r-total').textContent = String(rec.total);
    $('r-hit').textContent = `${sum.hit}/${r.notes.length}`;
    $('r-miss').textContent = String(sum.miss);
    $('r-combo').textContent = String(r.maxCombo);
    $('r-dt').textContent = sum.meanDt == null ? '–' : Math.abs(sum.meanDt) < 0.02 ? 'ぴったり' : sum.meanDt > 0 ? '遅れ気味' : '早め';
    $('result').classList.add('show');
    setStatus('st-main', '');
    refreshWeak(); renderParts(); renderSongs(); draw();
  }

  // ---------- 動画と譜面を合わせる ----------
  function setSync(kind, list) { song.sync = { kind, anchors: list }; song.updatedAt = Date.now(); recache(); saveDb(); renderSync(); draw(); }
  function renderSync() {
    const k = song.sync.kind;
    $('sync-meta').textContent = !song.videoId ? 'この曲には動画がありません。' : k === 'auto' ? `自動で合わせてあります(${song.sync.anchors.length}か所を記録)。` : k === 'manual' ? '手で合わせてあります。' : 'まだ合わせていません。今は最初の音を動画の0秒に置いています。';
    $('btn-auto').disabled = $('btn-here').disabled = $('in-vbpm').disabled = !song.videoId;
    if (document.activeElement !== $('in-vbpm')) $('in-vbpm').value = Math.round(song.sync.vbpm || song.settings.bpm || 60);
  }
  function manualSync(t1) {
    const vbpm = Math.max(30, Math.min(240, parseFloat($('in-vbpm').value) || song.settings.bpm));
    const f = firstS(), beatS = 60 / song.settings.bpm;
    song.sync.vbpm = vbpm;
    const list = [[f, t1], [f + beatS, t1 + 60 / vbpm]];
    setSync('manual', list);
    song.sync.vbpm = vbpm; song.sync.t1 = t1; saveDb();
    setStatus('st-sync', `最初の音を動画の${t1.toFixed(1)}秒に、テンポを${Math.round(vbpm)}に合わせました。`, 'ok');
  }
  $('btn-here').addEventListener('click', () => { if (!hasVideo()) { setStatus('st-sync', '動画を読み込めていません。', 'err'); return; } stopRun(); manualSync(tNow()); });
  $('in-vbpm').addEventListener('change', () => { if (song.sync.kind === 'manual') manualSync(song.sync.t1 || 0); });

  async function startAutoSync() {
    stopRun();
    if (needTap()) { setStatus('st-sync', $('st-main').textContent); return; }
    if (!hasVideo()) { setStatus('st-sync', '動画を読み込めていません。', 'err'); return; }
    let mic;
    try { mic = await openMic(); } catch (e) { setStatus('st-sync', micMessage(e), 'err'); return; }
    const notes = song.notes.filter((n) => n.string).map((n) => ({ id: n.id, t: n.t, midi: n.midi }));
    const an = new D.StreamAnalyzer(mic.sr);
    const judge = new D.FollowJudge(notes, { lookahead: 2 });
    const keepRate = song.rate; song.rate = 1;
    const r = run = { kind: 'sync', mic, an, judge, p0: null, keepRate };
    an.onOnset = (o, test) => { if (run === r && r.p0 != null) judge.onset(tAt(r.p0 + o.t * 1000), test); };
    mic.proc.onaudioprocess = (ev) => {
      if (run !== r) return;
      an.push(ev.inputBuffer.getChannelData(0));
      const p = performance.now() - (an.total / mic.sr) * 1000;
      if (r.p0 == null) { r.p0 = p; tPlay(0, false); } else if (p < r.p0) r.p0 = p;
    };
    keepAwake(true);
    $('btn-auto').textContent = '合わせるのを終える';
    r.step = () => {
      ui.viewV = tNow();
      const got = judge.times.filter((t) => t != null).length;
      setStatus('st-sync', `動画の音を聴いています… ${judge.events.length}か所のうち${got}か所を記録しました。曲が終わったら自動で止まります。`);
      if (judge.done || (self.YT && yt.state === self.YT.PlayerState.ENDED)) { finishAutoSync(); return; }
      draw();
    };
  }
  function finishAutoSync() {
    const r = run;
    if (!r || r.kind !== 'sync') return;
    run = null;
    r.mic.close(); tPause(); keepAwake(false);
    song.rate = r.keepRate;
    $('btn-auto').textContent = '自動で合わせる';
    const list = [];
    r.judge.events.forEach((ev, i) => {
      const v = r.judge.times[i];
      if (v == null) return;
      const last = list[list.length - 1];
      if (!last || (ev.t > last[0] + 1e-6 && v > last[1] + 0.02)) list.push([ev.t, v]);
    });
    const total = r.judge.events.length;
    if (list.length < 4 || list.length < total * 0.3) {
      setStatus('st-sync', `聴き取れたのは${total}か所のうち${list.length}か所で、合わせるには足りませんでした。動画の音量を上げるか、手で合わせてください。前の設定はそのままです。`, 'err');
      draw(); return;
    }
    setSync('auto', list);
    setStatus('st-sync', `${total}か所のうち${list.length}か所を記録して合わせました。「聴く」で、音符と動画がそろっているか確かめてください。`, 'ok');
  }
  $('btn-auto').addEventListener('click', () => { if (run && run.kind === 'sync') finishAutoSync(); else startAutoSync(); });

  // ---------- 止める ----------
  function stopRun(aborted) {
    if (!run) return;
    if (run.kind === 'judge') { finishJudge(aborted !== false); return; }
    if (run.kind === 'sync') { finishAutoSync(); return; }
    run = null; tPause(); keepAwake(false); ui.count = 0;
    $('btn-watch').textContent = '聴く'; $('btn-watch').setAttribute('aria-pressed', 'false');
    draw();
  }
  $('btn-judge').addEventListener('click', () => { if (run && run.kind === 'judge') finishJudge(false); else startJudge(); });
  $('btn-watch').addEventListener('click', () => { if (run && run.kind === 'listen') stopRun(); else startListen(); });
  $('btn-again').addEventListener('click', () => startJudge());
  $('btn-close-result').addEventListener('click', () => { $('result').classList.remove('show'); const rv = rangeV(); if (rv) { ui.viewV = rv.vs; draw(); } });
  $('sel-rate').addEventListener('change', (e) => { stopRun(); song.rate = parseFloat(e.target.value) || 1; saveDb(); draw(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && run) { stopRun(true); setStatus('st-main', '画面を離れたので中断しました。記録には残していません。'); } });

  // ---------- 履歴から苦手な所を出す ----------
  // 画面には回数を出さず、言葉だけにする。判定は「その音を含む直近 5 回のうち 6 割以上」(3 回以上の記録が要る)。
  function refreshWeak() {
    ui.flags = new Map();
    const runs = song.runs;
    for (let i = 0; i < song.notes.length; i++) {
      const recent = [];
      for (let k = runs.length - 1; k >= 0 && recent.length < 5; k--) if (i >= runs[k].ids[0] && i <= runs[k].ids[1]) recent.push(runs[k]);
      if (recent.length < 3) continue;
      for (const type of ['miss', 'late', 'early', 'weak']) {
        if (recent.filter((r) => r[type].includes(i)).length / recent.length >= 0.6) { ui.flags.set(i, type); break; }
      }
    }
    const byPart = song.parts.map(() => ({}));
    for (const [i, type] of ui.flags) { const p = byPart[partOf(i)]; p[type] = (p[type] || 0) + 1; }
    ui.partFlag = byPart.map((c) => { const e = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return e ? e[0] : null; });
    const ul = $('weak-list'); ul.textContent = '';
    ui.partFlag.forEach((type, i) => {
      if (!type) return;
      const li = document.createElement('li');
      const text = document.createElement('span'); text.className = 'grow'; text.textContent = `${song.parts[i].name}: ${TYPE_LABEL[type]}`;
      const btn = document.createElement('button'); btn.className = 'btn'; btn.type = 'button'; btn.textContent = 'ここを練習';
      btn.addEventListener('click', () => { stopRun(); song.range = { from: i, to: i }; $('chk-loop').checked = true; saveDb(); renderParts(); jumpToRange(); });
      li.append(text, btn); ul.appendChild(li);
    });
    $('weak-note').textContent = ul.children.length ? 'TABレーンの ▲ が外しやすい音です。' : song.runs.length >= 3 ? '今のところ、繰り返し外している所はありません。' : '同じ所を3回以上採点すると、外しやすい所がここに出ます。';
  }
  function jumpToRange() { const rv = rangeV(); if (rv) { ui.viewV = rv.vs; if (hasVideo() && yt.playedOnce) yt.player.seekTo(Math.max(0, rv.vs), true); else clock.at = rv.vs; } draw(); }

  // ---------- パートの表示と編集 ----------
  function renderParts() {
    const chips = $('part-chips'); chips.textContent = '';
    const make = (text, pressed, onClick, tag) => {
      const b = document.createElement('button'); b.className = 'chip'; b.type = 'button'; b.setAttribute('aria-pressed', String(pressed));
      const t = document.createElement('span'); t.textContent = text; b.appendChild(t);
      if (tag) { const s = document.createElement('span'); s.className = 'tag'; s.textContent = tag; b.appendChild(s); }
      b.addEventListener('click', onClick); chips.appendChild(b);
    };
    const n = song.parts.length, r = song.range;
    const setRange = (from, to) => { stopRun(); song.range = { from, to }; saveDb(); renderParts(); jumpToRange(); };
    if (n > 1) make('全部', r.from === 0 && r.to === n - 1, () => setRange(0, n - 1));
    song.parts.forEach((p, i) => {
      const selected = i >= r.from && i <= r.to && !(n > 1 && r.from === 0 && r.to === n - 1);
      make(p.name, n === 1 ? true : selected, () => {
        const all = r.from === 0 && r.to === n - 1;
        if (!all && i === r.to + 1) setRange(r.from, i);         // 隣を押すと範囲が伸びる
        else if (!all && i === r.from - 1) setRange(i, r.to);
        else setRange(i, i);
      }, ui.partFlag && ui.partFlag[i] ? TYPE_LABEL[ui.partFlag[i]] : '');
    });
    const ul = $('part-list'); ul.textContent = '';
    song.parts.forEach((p, i) => {
      const li = document.createElement('li');
      const input = document.createElement('input'); input.type = 'text'; input.value = p.name; input.className = 'grow'; input.setAttribute('aria-label', `パート${i + 1}の名前`);
      const wrap = document.createElement('label'); wrap.className = 'field grow'; wrap.appendChild(input);
      input.addEventListener('change', () => { p.name = input.value.trim() || `パート${i + 1}`; saveDb(); renderParts(); refreshWeak(); draw(); });
      li.appendChild(wrap);
      if (i > 0) {
        const del = document.createElement('button'); del.className = 'btn'; del.type = 'button'; del.textContent = '区切りを消す';
        del.addEventListener('click', () => { stopRun(); song.parts.splice(i, 1); song.range = { from: 0, to: song.parts.length - 1 }; saveDb(); refreshWeak(); renderParts(); draw(); });
        li.appendChild(del);
      }
      ul.appendChild(li);
    });
  }
  $('btn-split').addEventListener('click', () => {
    stopRun();
    const s = v2s(ui.viewV);
    const next = song.notes.find((n) => n.t >= s - 0.02);     // 区切りは音の頭にそろえる
    if (!next || next.t <= firstS() + 1e-6) { setStatus('st-parts', '曲の途中の位置に合わせてから押してください。', 'err'); return; }
    if (song.parts.some((p, i) => i > 0 && Math.abs(p.s - next.t) < 1e-6)) { setStatus('st-parts', 'その位置はもう区切ってあります。', 'err'); return; }
    song.parts.push({ name: '', s: next.t });
    song.parts.sort((a, b) => a.s - b.s);
    song.parts.forEach((p, i) => { if (!p.name) p.name = `パート${i + 1}`; });
    song.parts[0].s = 0;
    song.range = { from: 0, to: song.parts.length - 1 };
    saveDb(); refreshWeak(); renderParts(); draw();
    setStatus('st-parts', `${song.parts.length}個のパートに分けました。`, 'ok');
  });

  // ---------- 曲の一覧 ----------
  function renderSongs() {
    const ul = $('song-list'); ul.textContent = '';
    for (const s of db.songs) {
      const li = document.createElement('li');
      const b = document.createElement('button'); b.className = 'btn song grow'; b.type = 'button'; b.setAttribute('aria-pressed', String(song && s.id === song.id));
      const t = document.createElement('span'); t.textContent = s.title;
      const c = document.createElement('span'); c.className = 'caption';
      const last = s.runs.length ? s.runs[s.runs.length - 1] : null;
      c.textContent = (s.videoId ? '動画あり' : '動画なし') + (last ? `・最後の採点 ${new Date(last.at).toLocaleDateString('ja-JP')}` : '・まだ採点していません');
      b.append(t, c);
      b.addEventListener('click', () => openSong(s.id));
      const del = document.createElement('button'); del.className = 'btn'; del.type = 'button'; del.textContent = '消す';
      del.addEventListener('click', () => {
        if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = '本当に消す'; setTimeout(() => { del.dataset.sure = ''; del.textContent = '消す'; }, 4000); return; }
        db.songs = db.songs.filter((x) => x.id !== s.id);
        if (!db.songs.length) db.songs.push(sampleSong());
        if (song.id === s.id) openSong(db.songs[0].id); else { saveDb(); renderSongs(); }
      });
      li.append(b, del); ul.appendChild(li);
    }
  }
  function sampleSong() { return ST.newSong(S.sampleScore(), '', null); }
  function openSong(id) {
    stopRun();
    song = db.songs.find((s) => s.id === id) || db.songs[0];
    db.currentId = song.id;
    S.prepare(song.notes, song.settings);
    recache();
    ui.results = new Map(); ui.pops = []; $('result').classList.remove('show');
    clock.running = false;
    $('song-title').textContent = song.title;
    const src = $('song-src'); src.textContent = '';
    const k = song.source || {};
    if (song.url && /^https:\/\//.test(song.url)) { const a = document.createElement('a'); a.href = song.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = '元の動画'; src.append('出典: ', a); }
    else src.append(k.kind === 'sample' ? '出典: アプリに入っているサンプル' : '出典: 記入なし');
    if (k.kind === 'screenshot') src.append(`・スクショ${k.pages}枚から読み取り(原譜と未照合)`);
    $('sel-rate').value = String(song.rate);
    setStatus('st-main', ''); setStatus('st-sync', ''); setStatus('st-parts', '');
    refreshWeak(); renderParts(); renderSync(); renderSongs();
    jumpToRange();
    loadVideo();
    saveDb();
  }
  $('btn-add').addEventListener('click', () => {
    let score;
    try { score = JSON.parse($('ta-score').value); } catch (e) { setStatus('st-songs', '譜面データを読めませんでした。コピーした内容を最初から最後まで貼り付けてください。', 'err'); return; }
    const bad = ST.checkScore(score);
    if (bad) { setStatus('st-songs', bad, 'err'); return; }
    const url = $('in-url').value.trim() || (score.source && score.source.url) || '';
    const vid = videoId(url);
    if (url && !vid) { setStatus('st-songs', 'URLから動画を特定できませんでした。YouTubeの動画ページのURLを入れてください。', 'err'); return; }
    if ($('in-title').value.trim()) score.title = $('in-title').value.trim();
    const s = ST.newSong(score, url, vid);
    db.songs.unshift(s);
    $('ta-score').value = ''; $('in-url').value = ''; $('in-title').value = '';
    setStatus('st-songs', `「${s.title}」を追加しました。` + (vid ? '' : ' 動画のURLが無いので、動画なしで使えます。'), 'ok');
    openSong(s.id);
  });

  // ---------- 設定とデータ ----------
  $('in-lat').addEventListener('change', (e) => { db.settings.lat = Math.max(-300, Math.min(300, parseFloat(e.target.value) || 0)); e.target.value = db.settings.lat; saveDb(); });
  $('sel-mic').addEventListener('change', (e) => { db.settings.micLabel = e.target.value; saveDb(); });
  $('btn-export').addEventListener('click', async () => {
    const text = JSON.stringify(db);
    $('ta-data').value = text;
    try { await navigator.clipboard.writeText(text); setStatus('st-data', '全データをコピーしました。メモなどに貼り付けて控えてください。', 'ok'); }
    catch (e) { $('ta-data').focus(); $('ta-data').select(); setStatus('st-data', '自動でコピーできませんでした。枠の中をすべて選んでコピーしてください。'); }
  });
  $('btn-import').addEventListener('click', (e) => {
    let data;
    try { data = JSON.parse($('ta-data').value); } catch (err) { setStatus('st-data', '読み込めませんでした。書き出したデータをそのまま貼り付けてください。', 'err'); return; }
    if (!data || !Array.isArray(data.songs) || !data.songs.length) { setStatus('st-data', 'このアプリの書き出しデータではありません。', 'err'); return; }
    const btn = e.currentTarget;
    if (btn.dataset.sure !== '1') { btn.dataset.sure = '1'; btn.textContent = '今のデータを置き換える'; setStatus('st-data', 'もう一度押すと、今の曲と履歴がすべて貼り付けたデータに置き換わります。'); setTimeout(() => { btn.dataset.sure = ''; btn.textContent = '貼り付けたデータを読み込む'; }, 6000); return; }
    btn.dataset.sure = ''; btn.textContent = '貼り付けたデータを読み込む';
    db = ST.migrate(data);
    $('in-lat').value = db.settings.lat || 0;
    openSong(db.currentId);
    setStatus('st-data', `${db.songs.length}曲を読み込みました。`, 'ok');
  });

  // 動作確認用の読み取り口(画面の時計を外から読むだけ)
  self.GT_DEBUG = { now: () => tNow(), playing: () => tPlaying(), rate: () => rate() };

  // ---------- 起動 ----------
  (function frame() {
    if (run) run.step();
    else if (song && tPlaying()) { ui.viewV = tNow(); draw(); }
    requestAnimationFrame(frame);
  })();
  if (!db.songs.length) db.songs.push(sampleSong());
  $('in-lat').value = db.settings.lat || 0;
  fillMics([]);
  openSong(db.currentId);
})();
