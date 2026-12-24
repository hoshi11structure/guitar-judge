// test.js: 実機検証ページ(2回目)。音の経路(音声モード)、無音の動画でのギターの聞き取り、マイク停止後の復帰を確かめる
(function () {
  'use strict';
  const D = self.GT_DSP;
  const $ = (id) => document.getElementById(id);
  const events = [];
  const note = (text) => { events.push(`${new Date().toLocaleTimeString('ja-JP')} ${text}`); report(); };
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const db = (z) => (z > 0 ? Math.round(20 * Math.log10(z)) : -100);
  const env = { ua: navigator.userAgent, wakeLock: 'wakeLock' in navigator, audioSession: 'audioSession' in navigator };

  // ---------- 1. 動画 ----------
  let player = null;
  const video = { id: null, error: null, played: false };
  function videoId(url) {
    const m = String(url).match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/);
    return m ? m[1] : null;
  }
  function loadApi() {
    return new Promise((res, rej) => {
      if (self.YT && self.YT.Player) { res(); return; }
      self.onYouTubeIframeAPIReady = () => res();
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => rej(new Error('api'));
      document.head.appendChild(s);
    });
  }
  $('btn-load').addEventListener('click', async () => {
    const id = videoId($('in-video').value.trim());
    if (!id) { $('f-video').textContent = '動画: URLから動画を特定できませんでした。YouTubeの動画ページのURLを入れてください。'; return; }
    video.id = id; video.error = null; video.played = false;
    $('f-video').textContent = '動画: 読み込んでいます…';
    try { await loadApi(); } catch (e) { $('f-video').textContent = '動画: YouTubeのプレーヤーを読み込めませんでした。通信を確かめてください。'; return; }
    if (player && player.destroy) player.destroy();
    player = new self.YT.Player('player', {
      videoId: id, playerVars: { playsinline: 1, rel: 0 },
      events: {
        onReady: () => { $('f-video').textContent = '動画: 準備できました。動画を直接タップして再生してください。'; },
        onStateChange: (e) => {
          if (e.data === self.YT.PlayerState.PLAYING && !video.played) { video.played = true; $('f-video').textContent = '動画: 再生できました。次へ進んでください。'; note('動画の再生開始'); }
        },
        onError: (e) => { video.error = e.data; $('f-video').textContent = `動画: 再生できません(エラー ${e.data})`; note('動画エラー ' + e.data); }
      }
    });
  });

  // ---------- マイク ----------
  let ctx = null, mic = null, an = null, judge = null, stringIdx = -1, builtinId = null;
  const micInfo = { label: null, inputs: [], sr: null, error: null };
  let levels = [];
  const modeButtons = Array.from(document.querySelectorAll('[data-mode]'));
  const modes = {};            // 設定ごとの記録

  function closeMic() {
    if (!mic) return;
    mic.proc.onaudioprocess = null; mic.src.disconnect(); mic.proc.disconnect();
    mic.stream.getTracks().forEach((t) => t.stop());
    mic = null;
  }
  async function openMic(deviceId, session) {
    closeMic();
    let sessionSet = '指定なし';
    if (navigator.audioSession) {
      try { navigator.audioSession.type = session || 'auto'; sessionSet = navigator.audioSession.type; } catch (e) { sessionSet = (session || 'auto') + '(設定できず)'; }
    } else if (session) sessionSet = session + '(この端末では指定不可)';
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId) audio.deviceId = { exact: deviceId };
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    if (!ctx) ctx = new (self.AudioContext || self.webkitAudioContext)();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    const track = stream.getAudioTracks()[0];
    mic = { stream, src, proc, track };
    micInfo.label = track.label || '(名前なし)';
    micInfo.sr = ctx.sampleRate;
    an = new D.StreamAnalyzer(ctx.sampleRate);
    an.onOnset = onOnset;
    levels = [];
    proc.onaudioprocess = (ev) => {
      const x = ev.inputBuffer.getChannelData(0);
      an.push(x);
      levels.push(an.level);
      if (levels.length > 600) levels.shift();
      pitchFrom(x);
    };
    const devs = await navigator.mediaDevices.enumerateDevices();
    micInfo.inputs = devs.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || '(名前なし)' }));
    const b = micInfo.inputs.find((d) => /ipad|iphone|内蔵|built.?in|本体/i.test(d.label));
    builtinId = b ? b.id : null;
    $('f-mic').textContent = `マイク: 「${micInfo.label}」を使用中 / 本体マイク: ${b ? '「' + b.label + '」を見つけた' : '一覧から見つけられない(候補: ' + micInfo.inputs.map((d) => d.label).join(' / ') + ')'}`;
    return sessionSet;
  }
  $('btn-mic').addEventListener('click', async () => {
    try {
      await openMic(null, '');
      note(`マイク開始: ${micInfo.label}`);
      for (const b of modeButtons) b.disabled = false;
      for (const id of ['btn-muted', 'btn-strings', 'btn-stop']) $(id).disabled = false;
    } catch (e) { micInfo.error = e && e.name ? e.name : String(e); $('f-mic').textContent = `マイク: 使えませんでした(${micInfo.error})。ブラウザの設定でマイクを許可してください。`; note('マイク失敗: ' + micInfo.error); }
  });

  // ---------- 2. 音声モードを順に試す ----------
  const MODE_KEY = { '': 'A', 'play-and-record': 'B', playback: 'C' };
  for (const btn of modeButtons) {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.mode, key = MODE_KEY[mode];
      $('f-mode').textContent = `設定${key}に切り替えています…`;
      const rec = modes[key] = { mode: mode || 'auto', session: null, mic: null, level: null, track: null, error: null };
      try {
        rec.session = await openMic(builtinId, mode);
        rec.mic = micInfo.label;
        await new Promise((r) => setTimeout(r, 2500));
        const v = levels.slice().sort((a, b) => a - b);
        rec.level = `${db(v[v.length >> 1] || 0)}dB`;
        rec.track = `${mic.track.readyState}${mic.track.muted ? '・ミュート' : ''}`;
        $('f-mode').textContent = `設定${key}: マイクは「${rec.mic}」、入力の大きさ ${rec.level}。動画の音がどこから出ているか、下で答えてください。`;
      } catch (e) {
        rec.error = e && e.name ? e.name : String(e);
        $('f-mode').textContent = `設定${key}: マイクを使えませんでした(${rec.error})。音がどこから出ているかは答えてください。`;
      }
      note(`設定${key}: 音声モード=${rec.session} マイク=${rec.mic} 入力=${rec.level} 状態=${rec.track}${rec.error ? ' 失敗=' + rec.error : ''}`);
    });
  }

  (function meter() {
    const z = levels.length ? levels[levels.length - 1] : 0;
    $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (db(z) + 70) * 1.6)) + '%';
    requestAnimationFrame(meter);
  })();

  // ---------- 3. 無音の動画 + 開放弦 ----------
  const OPEN = [40, 45, 50, 55, 59, 64];
  const strings = { result: [], mic: null, muted: false, diag: [], onsets: [0, 0, 0, 0, 0, 0] };
  $('btn-muted').addEventListener('click', async () => {
    try {
      await openMic(builtinId, '');
      if (player) { player.mute(); player.playVideo(); strings.muted = true; }
      $('f-strings').textContent = `マイクは「${micInfo.label}」。動画は無音にしました。「開放弦テストを始める」を押してください。`;
      note(`無音再生: マイク=${micInfo.label}`);
    } catch (e) { $('f-strings').textContent = `マイクを切り替えられませんでした(${e && e.name})`; }
  });
  function onOnset(o, test) {
    if (!judge || stringIdx < 0) return;
    const idx = stringIdx;
    const fr = an.frames[an.frames.length - 1];
    const top = fr.peaks.slice().sort((a, b) => b.m - a.m).slice(0, 8).sort((a, b) => a.f - b.f).map((p) => `${Math.round(p.f)}:${db(p.m)}`).join(' ');
    const r = test(OPEN[idx], { mates: new Set([OPEN[idx]]) });
    strings.onsets[idx]++;
    strings.diag[idx] = (strings.diag[idx] || []).concat(`${r.hit ? '○' : '×'}比${r.ratio.toFixed(1)}[${top}]`).slice(-2);
    judge.onset(o.t, test);
  }
  function paintStrings() {
    const el = $('strings').children;
    for (let i = 0; i < 6; i++) el[i].className = strings.result[i] === true ? 'ok' : strings.result[i] === false ? 'ng' : i === stringIdx ? 'now' : '';
  }
  $('btn-strings').addEventListener('click', () => {
    strings.result = []; strings.diag = []; strings.onsets = [0, 0, 0, 0, 0, 0]; strings.mic = micInfo.label;
    const notes = OPEN.map((m, i) => ({ id: i, t: i * 2, d: 1, midi: m }));
    judge = new D.FollowJudge(notes, { lookahead: 0 });
    stringIdx = 0;
    judge.onChange = () => {
      for (let i = 0; i < 6; i++) { const r = judge.results.get(i); if (r) strings.result[i] = r.state === 'hit'; }
      stringIdx = judge.done ? -1 : judge.idx;
      paintStrings();
      if (judge.done) { $('btn-skip').disabled = true; $('f-strings').textContent = '開放弦テストが終わりました。次へ進んでください。'; note('開放弦: ' + strings.result.map((ok, i) => `${6 - i}弦${ok ? '○' : '×'}`).join(' ')); }
      report();
    };
    $('btn-skip').disabled = false;
    paintStrings();
    note(`開放弦テスト開始: マイク=${micInfo.label} 動画無音=${strings.muted ? 'はい' : 'いいえ'}`);
  });
  $('btn-skip').addEventListener('click', () => { if (judge && !judge.done) judge.skip(); });

  let lastPitchAt = 0;
  function pitchFrom(x) {
    const now = performance.now();
    if (now - lastPitchAt < 120) return;
    lastPitchAt = now;
    const sr = ctx.sampleRate, n = x.length;
    let r0 = 0;
    for (let i = 0; i < n; i++) r0 += x[i] * x[i];
    if (Math.sqrt(r0 / n) < 0.004) { $('pitch').textContent = '–'; return; }
    const lo = Math.floor(sr / 1000), hi = Math.min(n - 2, Math.floor(sr / 70));
    const acf = new Float32Array(hi + 2);
    for (let lag = lo; lag <= hi + 1; lag++) { let s = 0; for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag]; acf[lag] = s / r0; }
    let best = 0, bestLag = 0;
    for (let lag = lo + 1; lag <= hi; lag++) if (acf[lag] > acf[lag - 1] && acf[lag] >= acf[lag + 1] && acf[lag] > 0.55 && acf[lag] > best + 0.05) { best = acf[lag]; bestLag = lag; }
    if (!bestLag) { $('pitch').textContent = '–'; return; }
    const a = acf[bestLag - 1], b = acf[bestLag], c = acf[bestLag + 1];
    const lag = bestLag + (a - c) / (2 * (a - 2 * b + c) || 1);
    const midi = 69 + 12 * Math.log2(sr / lag / 440);
    const near = Math.round(midi), cents = Math.round((midi - near) * 100);
    $('pitch').textContent = `${noteName(near)} ${cents >= 0 ? '+' : ''}${cents}`;
  }

  // ---------- 4. マイクを止めて音を戻す ----------
  const stop = { done: false, session: null };
  $('btn-stop').addEventListener('click', async () => {
    closeMic();
    if (ctx) { try { await ctx.close(); } catch (e) { /* 閉じられなくても続ける */ } ctx = null; }
    if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; stop.session = navigator.audioSession.type; } catch (e) { stop.session = '設定できず'; } }
    if (player) { player.unMute(); player.playVideo(); }
    stop.done = true; stringIdx = -1;
    $('f-mic').textContent = 'マイク: 止めました';
    note(`マイク停止: 音声モード=${stop.session || '指定なし'}`);
  });

  // ---------- 5. 結果 ----------
  const answer = (name) => { const el = document.querySelector(`input[name="${name}"]:checked`); return el ? el.value : '未回答'; };
  function report() {
    const m = (k) => { const r = modes[k]; return r ? `音声モード=${r.session} / マイク=${r.mic} / 入力=${r.level} / 状態=${r.track}${r.error ? ' / 失敗=' + r.error : ''} / 音: ${answer('mode' + k)}` : `未実施 / 音: ${answer('mode' + k)}`; };
    const lines = [
      '【実機検証の結果(2回目)】',
      `ブラウザ: ${env.ua}`,
      `画面: ${innerWidth}×${innerHeight} / 画面消灯防止: ${env.wakeLock ? '使える' : '使えない'} / 音声モード指定: ${env.audioSession ? '使える' : '使えない'}`,
      `動画ID: ${video.id || '未入力'} / 再生: ${video.played ? 'できた' : 'していない'} / エラー: ${video.error == null ? 'なし' : video.error}`,
      `入力の候補: ${micInfo.inputs.map((d) => d.label).join(' / ') || '不明'}${micInfo.error ? ' / マイク失敗: ' + micInfo.error : ''}`,
      `設定A(指定なし): ${m('A')}`,
      `設定B(再生と録音): ${m('B')}`,
      `設定C(再生優先): ${m('C')}`,
      `開放弦テスト: ${strings.result.length || strings.mic ? OPEN.map((x, i) => `${6 - i}弦${strings.result[i] === true ? '○' : strings.result[i] === false ? '×' : '未'}`).join(' ') : '未実施'} / マイク=${strings.mic || '-'} / 動画無音=${strings.muted ? 'はい' : 'いいえ'} / ${micInfo.sr || '?'}Hz`,
      `マイク停止後の音: ${stop.done ? answer('after') : '未実施'}`,
      '--- 診断(弦ごとに、聞こえた回数と最後の2回の中身) ---',
      ...OPEN.map((x, i) => `${6 - i}弦 ${strings.onsets[i]}回 ${(strings.diag[i] || []).join(' ')}`),
      '--- 経過 ---',
      ...events.slice(-30)
    ];
    $('report').value = lines.join('\n');
  }
  document.addEventListener('change', (e) => { if (e.target.matches('input[type=radio]')) note(`回答: ${e.target.name}=${e.target.value}`); });
  $('btn-copy').addEventListener('click', async () => {
    report();
    try { await navigator.clipboard.writeText($('report').value); $('f-copy').textContent = 'コピーしました。Claudeに貼り付けてください。'; }
    catch (e) { $('report').focus(); $('report').select(); $('f-copy').textContent = '自動でコピーできませんでした。枠の中の文字をすべて選んでコピーしてください。'; }
  });
  report();
})();
