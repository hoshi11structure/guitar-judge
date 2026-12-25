// test.js: 実機検証ページ(3回目)。
// (1) マイク使用中の動画の音の出口 (2) ギターの各弦の聞き取り。弾くたびに、聞こえた高さと大きさを出す。
(function () {
  'use strict';
  const D = self.GT_DSP;
  const $ = (id) => document.getElementById(id);
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const db = (z) => (z > 1e-6 ? Math.round(20 * Math.log10(z)) : -120);
  const clock = () => new Date().toLocaleTimeString('ja-JP');
  const OPEN = [40, 45, 50, 55, 59, 64];
  const MAX_REC = 40;                   // 録音の上限(秒)

  const ua = navigator.userAgent;
  const device = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : 'その他';
  $('f-device').textContent = `この端末: ${device}` + (device === 'iPad' ? '' : '(本番で使うのはiPadです。iPadで開き直してください)');

  const state = { events: [], answers: {}, video: { id: null, error: null, played: false }, mic: { label: null, inputs: [], sr: null, error: null }, strings: OPEN.map(() => ({ result: '未', tries: 0 })), plucks: [], quiet: null, loud: null };
  const note = (text) => { state.events.push(`${clock()} ${text}`); report(); };

  // ---------- 回答 ----------
  const CHOICES = {
    micOn: ['iPadのスピーカーから出た', 'イヤホンから普通に聞こえる', 'イヤホンだが音が悪い', '聞こえない'],
    noBuds: ['iPadのスピーカーから出た', '聞こえない', '試していない'],
    after: ['イヤホンから普通に聞こえる', 'イヤホンだが音が悪い', 'iPadのスピーカーから出た', '聞こえない']
  };
  for (const box of document.querySelectorAll('[data-q]')) {
    const q = box.dataset.q;
    for (const text of CHOICES[q]) {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'radio'; input.name = q; input.value = text;
      input.addEventListener('change', () => { state.answers[q] = text; note(`回答: ${q}=${text}`); });
      label.append(input, text); box.appendChild(label);
    }
  }

  // ---------- 1. 動画 ----------
  let player = null;
  function videoId(url) { const m = String(url).match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/); return m ? m[1] : null; }
  function loadApi() {
    return new Promise((res, rej) => {
      if (self.YT && self.YT.Player) { res(); return; }
      self.onYouTubeIframeAPIReady = () => res();
      const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onerror = () => rej(new Error('api'));
      document.head.appendChild(s);
    });
  }
  $('btn-load').addEventListener('click', async () => {
    const id = videoId($('in-video').value.trim());
    if (!id) { $('f-video').textContent = '動画: URLから動画を特定できませんでした。YouTubeの動画ページのURLを入れてください。'; return; }
    state.video = { id, error: null, played: false };
    $('f-video').textContent = '動画: 読み込んでいます…';
    try { await loadApi(); } catch (e) { $('f-video').textContent = '動画: プレーヤーを読み込めませんでした。通信を確かめてください。'; return; }
    if (player && player.destroy) player.destroy();
    player = new self.YT.Player('player', {
      videoId: id, playerVars: { playsinline: 1, rel: 0 },
      events: {
        onReady: () => { $('f-video').textContent = '動画: 準備できました。動画を直接タップして再生してください。'; },
        onStateChange: (e) => { if (e.data === self.YT.PlayerState.PLAYING && !state.video.played) { state.video.played = true; $('f-video').textContent = '動画: 再生できました。'; note('動画の再生開始'); } },
        onError: (e) => { state.video.error = e.data; $('f-video').textContent = `動画: 再生できません(エラー ${e.data})`; note('動画エラー ' + e.data); }
      }
    });
  });

  // ---------- マイク ----------
  let mic = null;
  // マイクを開けなかった理由を、対処が分かる言葉にする
  function micMessage(e) {
    const n = (e && e.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'マイクが許可されていません。iPadの「設定」でChrome(またはSafari)のマイクをオンにし、このページを開き直して、聞かれたら「許可」を選んでください。';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'マイクが見つかりませんでした。イヤホンをつなぎ直すか外してから、もう一度押してください。';
    if (n === 'NotReadableError' || n === 'AbortError') return 'マイクをほかのアプリが使っているようです。通話や録音のアプリを閉じてから、もう一度押してください。';
    return 'マイクを使えませんでした(' + (n || (e && e.message) || '理由不明') + ')。ページを開き直してから、もう一度押してください。';
  }
  async function openMic() {
    if (mic) return mic;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('この環境ではマイクを使えません');
    // マイクを止めた時に音声モードを再生専用にしているので、開く前に元へ戻す(戻さないと2回目から開けない)
    if (navigator.audioSession) { try { navigator.audioSession.type = 'auto'; } catch (e) { /* 指定できない端末 */ } }
    const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let stream = await navigator.mediaDevices.getUserMedia({ audio: base });
    let track = stream.getAudioTracks()[0];
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.label);
    state.mic.inputs = inputs.map((d) => d.label);
    const builtin = inputs.find((d) => /ipad|iphone|内蔵|built.?in|本体|macbook/i.test(d.label));
    if (builtin && builtin.label !== track.label) {
      stream.getTracks().forEach((t) => t.stop());
      stream = await navigator.mediaDevices.getUserMedia({ audio: Object.assign({ deviceId: { exact: builtin.deviceId } }, base) });
      track = stream.getAudioTracks()[0];
    }
    const ctx = new (self.AudioContext || self.webkitAudioContext)();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    state.mic.label = track.label; state.mic.sr = ctx.sampleRate;
    const settings = track.getSettings ? track.getSettings() : {};
    state.mic.settings = `自動音量調整=${settings.autoGainControl} 雑音抑制=${settings.noiseSuppression} 反響除去=${settings.echoCancellation}`;
    mic = { ctx, stream, src, proc, an: new D.StreamAnalyzer(ctx.sampleRate), peaks: [], rec: [], recLen: 0, listening: false, quietHist: [] };
    mic.an.onOnset = onPluck;
    proc.onaudioprocess = onAudio;
    $('f-mic').textContent = `マイク: ${track.label}(${ctx.sampleRate}Hz)`;
    $('btn-stop').disabled = false;
    note(`マイク開始: ${track.label} / ${state.mic.settings}`);
    return mic;
  }
  function closeMic() {
    if (!mic) return;
    mic.proc.onaudioprocess = null; mic.src.disconnect(); mic.proc.disconnect();
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.ctx.close().catch(() => {});
    lastRec = mic.rec.length ? { chunks: mic.rec, len: mic.recLen, sr: mic.ctx.sampleRate } : lastRec;
    mic = null;
    if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; } catch (e) { /* 指定できない端末 */ } }
    $('f-mic').textContent = 'マイク: 止めました'; $('btn-stop').disabled = true;
    note('マイク停止');
  }
  $('btn-mic').addEventListener('click', async () => {
    try { await openMic(); } catch (e) { state.mic.error = e.name || e.message; $('f-mic').textContent = 'マイク: ' + micMessage(e); note('マイク失敗 ' + state.mic.error); }
  });
  $('btn-stop').addEventListener('click', () => { endListening(); closeMic(); if (player && player.unMute) { player.unMute(); player.playVideo(); } });

  // ---------- 2. 聞き取り ----------
  let stringIdx = -1, lastRec = null, frameCount = 0;
  function onAudio(ev) {
    if (!mic) return;
    const block = ev.inputBuffer.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < block.length; i++) { const a = Math.abs(block[i]); if (a > peak) peak = a; }
    mic.an.push(block);
    const t = mic.an.total / mic.an.sr;
    mic.peaks.push({ t, peak }); if (mic.peaks.length > 60) mic.peaks.shift();
    // 静かな時の大きさ: 直近およそ3秒の中で小さい方の値
    mic.quietHist.push(mic.an.level); if (mic.quietHist.length > 64) mic.quietHist.shift();
    const sorted = mic.quietHist.slice().sort((a, b) => a - b);
    state.quiet = db(sorted[Math.floor(sorted.length * 0.1)]);
    if (mic.listening && mic.recLen < MAX_REC * mic.an.sr) { mic.rec.push(Float32Array.from(block)); mic.recLen += block.length; }
    if (++frameCount % 4 === 0) {
      $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (db(peak) + 80) * 1.25)) + '%';
      $('f-level').textContent = `入力: 今 ${db(peak)}dB / 静かな時 ${state.quiet}dB` + (state.loud != null ? ` / 弾いた時の最大 ${state.loud}dB` : '');
    }
  }
  function onPluck(o, test) {
    if (!mic || !mic.listening) return;
    const an = mic.an;
    let peak = 0;
    for (const p of mic.peaks) if (p.t >= o.t - 0.03 && p.t <= o.t + 0.3 && p.peak > peak) peak = p.peak;
    const level = db(peak);
    if (state.loud == null || level > state.loud) state.loud = level;
    const frames = an.frames.filter((f) => f.t >= o.t + 0.17 && f.t <= o.t + 0.3);
    const g = D.guessPitch(frames);
    const rec = { at: clock(), level, quiet: state.quiet, hz: g ? Math.round(g.hz * 10) / 10 : null, name: g ? noteName(g.midi) : null, cents: g ? g.cents : null, target: null, hit: null, ratio: null };
    const last = frames[frames.length - 1];
    rec.peaks = last ? last.peaks.slice().sort((a, b) => b.m - a.m).slice(0, 6).sort((a, b) => a.f - b.f).map((p) => `${Math.round(p.f)}:${db(p.m)}`).join(' ') : '';
    if (stringIdx >= 0 && stringIdx < 6) {
      const r = test(OPEN[stringIdx], { mates: new Set(), repeat: false });
      rec.target = `${6 - stringIdx}弦`; rec.hit = r.hit; rec.ratio = Math.min(99, Math.round(r.ratio * 10) / 10);
      state.strings[stringIdx].tries++;
      if (r.hit) { state.strings[stringIdx].result = '○'; nextString(); }
    }
    state.plucks.push(rec); if (state.plucks.length > 60) state.plucks.shift();
    $('heard').textContent = g ? `${rec.name} ${rec.hz}Hz` : '高さ不明';
    const li = document.createElement('li');
    li.textContent = `${rec.at} 大きさ ${level}dB / ` + (g ? `${rec.name} ${rec.hz}Hz(${rec.cents >= 0 ? '+' : ''}${rec.cents}セント)` : '高さ不明') + (rec.target ? ` / ${rec.target}として ${rec.hit ? '○' : '×'}` : '');
    const log = $('log'); log.prepend(li); while (log.children.length > 8) log.lastElementChild.remove();
    report();
  }
  function paintStrings() {
    const spans = $('strings').children;
    for (let i = 0; i < 6; i++) {
      const r = state.strings[i].result;
      spans[i].className = i === stringIdx ? 'now' : r === '○' ? 'ok' : r === '×' ? 'ng' : '';
      spans[i].textContent = `${6 - i}弦 ${noteName(OPEN[i]).replace(/\d/, '')}` + (r === '○' ? ' ○' : r === '×' ? ' ×' : '');
    }
  }
  function nextString() {
    stringIdx++;
    if (stringIdx >= 6) { $('btn-skip').disabled = true; note('開放弦: ' + state.strings.map((s, i) => `${6 - i}弦${s.result}`).join(' ')); }
    paintStrings();
  }
  $('btn-strings').addEventListener('click', async () => {
    try { await openMic(); } catch (e) { state.mic.error = e.name || e.message; $('f-level').textContent = '入力: ' + micMessage(e); note('マイク失敗 ' + state.mic.error); return; }
    if (player && player.pauseVideo) player.pauseVideo();
    state.strings = OPEN.map(() => ({ result: '未', tries: 0 })); state.plucks = []; state.loud = null;
    mic.rec = []; mic.recLen = 0; mic.listening = true; stringIdx = 0;
    $('log').textContent = ''; $('heard').textContent = '–';
    $('btn-skip').disabled = false; $('btn-end').disabled = false; $('btn-save').disabled = true;
    paintStrings(); note('聞き取り開始: マイク=' + state.mic.label);
  });
  $('btn-skip').addEventListener('click', () => { if (stringIdx >= 0 && stringIdx < 6) { state.strings[stringIdx].result = '×'; nextString(); report(); } });
  function endListening() {
    if (!mic || !mic.listening) return;
    mic.listening = false; stringIdx = -1;
    lastRec = mic.rec.length ? { chunks: mic.rec, len: mic.recLen, sr: mic.ctx.sampleRate } : null;
    $('btn-skip').disabled = true; $('btn-end').disabled = true; $('btn-save').disabled = !lastRec;
    paintStrings(); note('聞き取り終了');
  }
  $('btn-end').addEventListener('click', endListening);

  // ---------- 録音の保存(任意) ----------
  function wavBlob(r) {
    const buf = new ArrayBuffer(44 + r.len * 2), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + r.len * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, r.sr, true); v.setUint32(28, r.sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, r.len * 2, true);
    let o = 44;
    for (const c of r.chunks) for (let i = 0; i < c.length; i++) { v.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true); o += 2; }
    return new Blob([buf], { type: 'audio/wav' });
  }
  $('btn-save').addEventListener('click', async () => {
    if (!lastRec) return;
    const file = new File([wavBlob(lastRec)], 'guitar-test.wav', { type: 'audio/wav' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); $('f-save').textContent = '共有の画面を出しました。「ファイルに保存」を選ぶと保存できます。'; note('録音を共有'); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    $('f-save').textContent = '保存を始めました。保存先はブラウザのダウンロードです。'; note('録音を保存');
  });

  // ---------- 3. 結果 ----------
  function report() {
    const s = state, L = [];
    L.push('【実機検証の結果(3回目)】');
    L.push(`端末: ${device} / 画面: ${screen.width}×${screen.height} / ブラウザ: ${(ua.match(/(CriOS|Version|Chrome|Firefox)\/[\d.]+/) || [ua.slice(0, 60)])[0]}`);
    L.push(`マイク: ${s.mic.label || '未使用'}${s.mic.sr ? ' / ' + s.mic.sr + 'Hz' : ''}${s.mic.settings ? ' / ' + s.mic.settings : ''}${s.mic.error ? ' / 失敗=' + s.mic.error : ''}`);
    L.push(`入力の候補: ${s.mic.inputs.join(' / ') || '-'}`);
    L.push(`動画: ${s.video.id || 'なし'}${s.video.played ? ' 再生できた' : ''}${s.video.error ? ' エラー' + s.video.error : ''}`);
    L.push(`マイク使用中の動画の音: ${s.answers.micOn || '未回答'} / イヤホンをしまうと: ${s.answers.noBuds || '未回答'} / マイクを止めた後: ${s.answers.after || '未回答'}`);
    L.push(`入力の大きさ: 静かな時 ${s.quiet == null ? '-' : s.quiet + 'dB'} / 弾いた時の最大 ${s.loud == null ? '-' : s.loud + 'dB'}`);
    L.push(`開放弦: ${s.strings.map((x, i) => `${6 - i}弦${x.result}(${x.tries}回)`).join(' ')}`);
    L.push('--- 弾いた音(時刻 / 大きさ / 聞こえた高さ / 目標と判定 / 強い成分 Hz:dB) ---');
    for (const p of s.plucks) L.push(`${p.at} ${p.level}dB ${p.hz ? `${p.name} ${p.hz}Hz ${p.cents >= 0 ? '+' : ''}${p.cents}c` : '高さ不明'}${p.target ? ` ${p.target}${p.hit ? '○' : '×'} 比${p.ratio}` : ''} [${p.peaks}]`);
    L.push('--- 経過 ---');
    L.push(...s.events);
    $('report').value = L.join('\n');
  }
  $('btn-copy').addEventListener('click', async () => {
    report();
    try { await navigator.clipboard.writeText($('report').value); $('f-copy').textContent = 'コピーしました。チャットに貼り付けてください。'; }
    catch (e) { $('report').focus(); $('report').select(); $('f-copy').textContent = '自動でコピーできませんでした。枠の中をすべて選んでコピーしてください。'; }
  });
  paintStrings(); report();
})();
