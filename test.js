// test.js: 実機検証ページ(6回目)。チューナーと同じ方式で音の高さを読めるかだけを確かめる。
// 高さの読み取りは pitchy(McLeod Pitch Method, MIT)をそのまま使う。こちらでは何も判定しない。
// 設定は弦楽器用チューナー @chordbook/tuner の既定値に合わせた: はっきり度 0.9 超だけ採用、バッファ 8192、50 ミリ秒ごと、
// 入力は低域・高域を切ってから調べる。こちらで変えたのは2点: 周波数の範囲(ギター用に 60〜1400Hz)と、
// 同じ高さが3回(0.15秒)続いてから表示すること(1回だけの読みは出さない)。
(function () {
  'use strict';
  const { PitchDetector } = self.Pitchy;
  const $ = (id) => document.getElementById(id);
  const VERSION = '6回目用 (12/26 e)';
  const CLARITY = 0.9, MIN_HZ = 60, MAX_HZ = 1400, INTERVAL = 50, MAX_REC = 40;
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const OPEN = [{ s: 6, midi: 40 }, { s: 5, midi: 45 }, { s: 4, midi: 50 }, { s: 3, midi: 55 }, { s: 2, midi: 59 }, { s: 1, midi: 64 }];
  const hzOf = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const db = (z) => (z > 1e-6 ? Math.round(20 * Math.log10(z)) : -120);
  const clock = () => new Date().toLocaleTimeString('ja-JP');
  const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
  const signed = (n) => (n >= 0 ? '+' : '') + n;

  const ua = navigator.userAgent;
  const device = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : 'その他';
  $('f-device').textContent = `版: ${VERSION} / この端末: ${device}` + (device === 'iPad' ? '' : '(本番で使うのはiPadです。iPadで開き直してください)');

  const state = { events: [], answers: {}, mic: { label: null, inputs: [], sr: null, error: null, buf: null }, notes: [], frames: 0, accepted: 0, quiet: null, loud: null };
  const note = (text) => { state.events.push(`${clock()} ${text}`); report(); };

  // ---------- 回答 ----------
  const CHOICES = {
    tuner: ['同じだった(差は10セント以内)', '違った', '比べていない'],
    walk: ['何も出なかった', '音の名前が出た', '試していない'],
    match: ['どの弦も合っていた', '合わない弦があった', '表示が出ない弦があった']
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
  $('in-tuner').addEventListener('change', () => { state.answers.tunerText = $('in-tuner').value.trim(); report(); });

  // マイクを開けなかった理由を、対処が分かる言葉にする
  function micMessage(e) {
    const n = (e && e.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'マイクが許可されていません。iPadの「設定」でChrome(またはSafari)のマイクをオンにし、このページを開き直して、聞かれたら「許可」を選んでください。';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'マイクが見つかりませんでした。イヤホンをつなぎ直すか外してから、もう一度押してください。';
    if (n === 'NotReadableError' || n === 'AbortError') return 'マイクをほかのアプリが使っているようです。通話や録音のアプリを閉じてから、もう一度押してください。';
    return 'マイクを使えませんでした(' + (n || (e && e.message) || '理由不明') + ')。ページを開き直してから、もう一度押してください。';
  }

  // ---------- マイク ----------
  let mic = null, lastRec = null;
  async function openMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('この環境ではマイクを使えません');
    const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    // マイクを止めた時に音声モードを再生専用にしているので、開く前に元へ戻す。だめなら「再生と録音」にして1回やり直す。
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
    // 参照したチューナーと同じ構成: 低域と高域を切ってから、決まった長さの波形を取り出す
    const highpass = new BiquadFilterNode(ctx, { type: 'highpass', frequency: MIN_HZ });
    const lowpass = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: MAX_HZ });
    const size = ctx.sampleRate >= 32000 ? 8192 : 4096;      // 44.1kHz で約0.19秒。16kHz の時は約0.26秒
    const analyser = new AnalyserNode(ctx, { fftSize: size, smoothingTimeConstant: 0 });
    src.connect(lowpass); lowpass.connect(highpass); highpass.connect(analyser);
    // 録音(任意の保存用)と入力の大きさ。高さの読み取りには使わない
    const proc = ctx.createScriptProcessor(2048, 1, 1), mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    state.mic.label = track.label; state.mic.sr = ctx.sampleRate; state.mic.buf = size;
    track.onmute = () => { note('マイクの音が止められた(mute)'); $('f-read').textContent = 'マイクの音が止められました。「終える」を押してから、もう一度「始める」を押してください。'; }; track.onunmute = () => note('マイクの音が戻った(unmute)'); track.onended = () => note('マイクが切れた(ended)');
    const m = { ctx, stream, src, analyser, proc, detector: PitchDetector.forFloat32Array(size), input: new Float32Array(size), rec: [], recLen: 0, peak: 0, quietHist: [], timer: 0, cur: null, lastShown: 0 };
    proc.onaudioprocess = (ev) => {
      const b = ev.inputBuffer.getChannelData(0); let pk = 0, sq = 0;
      for (let i = 0; i < b.length; i++) { const a = Math.abs(b[i]); if (a > pk) pk = a; sq += b[i] * b[i]; }
      m.peak = Math.max(m.peak, pk);
      m.quietHist.push(Math.sqrt(sq / b.length)); if (m.quietHist.length > 64) m.quietHist.shift();
      if (m.recLen < MAX_REC * ctx.sampleRate) { m.rec.push(Float32Array.from(b)); m.recLen += b.length; }
    };
    m.timer = setInterval(tick, INTERVAL);
    note(`マイク開始: ${track.label} / ${ctx.sampleRate}Hz / バッファ ${size}`);
    return m;
  }
  function closeMic() {
    if (!mic) return;
    clearInterval(mic.timer); finishNote();
    mic.proc.onaudioprocess = null; mic.src.disconnect(); mic.proc.disconnect();
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.ctx.close().catch(() => {});
    lastRec = mic.rec.length ? { chunks: mic.rec, len: mic.recLen, sr: mic.ctx.sampleRate } : lastRec;
    mic = null;
    if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; } catch (e) { /* 指定できない端末 */ } }
    $('btn-start').disabled = false; $('btn-end').disabled = true; $('btn-save').disabled = !lastRec;
    note('マイク停止');
  }

  // ---------- 読み取り(50ミリ秒ごと) ----------
  function nearestOpen(hz) {
    let best = null;
    for (const o of OPEN) { const c = 1200 * Math.log2(hz / hzOf(o.midi)); if (!best || Math.abs(c) < Math.abs(best.c)) best = { o, c }; }
    return best;
  }
  function tick() {
    if (!mic) return;
    mic.analyser.getFloatTimeDomainData(mic.input);
    const [hz, clarity] = mic.detector.findPitch(mic.input, mic.ctx.sampleRate);
    const pk = mic.peak; mic.peak = 0;
    const sorted = mic.quietHist.slice().sort((a, b) => a - b); state.quiet = sorted.length ? db(sorted[Math.floor(sorted.length * 0.1)]) : null;
    state.frames++;
    $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (db(pk) + 80) * 1.25)) + '%';
    $('f-level').textContent = `入力: 今 ${db(pk)}dB / 静かな時 ${state.quiet == null ? '-' : state.quiet + 'dB'}` + (state.loud != null ? ` / 読み取れた時の最大 ${state.loud}dB` : '');
    const now = performance.now();
    if (!(clarity > CLARITY && hz > MIN_HZ && hz < MAX_HZ)) {
      // 音程として読めない。1秒続いたら表示を消す
      if (mic.cur && now - mic.cur.last > 300) finishNote();
      if (now - mic.lastShown > 1000) { $('note').textContent = '–'; $('cents-bar').firstElementChild.style.display = 'none'; $('f-read').textContent = '音程のある音は聞こえていません'; $('f-string').textContent = ''; }
      return;
    }
    state.accepted++;
    if (state.loud == null || db(pk) > state.loud) state.loud = db(pk);
    // 同じ高さ(±80セント)が続く間を1つの音としてまとめる
    if (mic.cur && Math.abs(1200 * Math.log2(hz / median(mic.cur.hz))) > 80) finishNote();
    if (!mic.cur) mic.cur = { at: clock(), hz: [], cl: [], pk: [], last: now, logged: null };
    mic.cur.hz.push(hz); mic.cur.cl.push(clarity); mic.cur.pk.push(pk); mic.cur.last = now;
    if (mic.cur.hz.length < 3) return;       // 表示と記録は、同じ高さが3回(0.15秒)続いてから。1回だけの読みは出さない
    mic.lastShown = now;
    const midiF = 69 + 12 * Math.log2(hz / 440), midi = Math.round(midiF), cents = Math.round((midiF - midi) * 100), op = nearestOpen(hz);
    $('note').textContent = `${noteName(midi)}  ${hz.toFixed(1)}Hz`;
    const dot = $('cents-bar').firstElementChild; dot.style.display = 'block'; dot.style.left = (50 + cents) + '%';
    $('f-read').textContent = `${noteName(midi)} から ${signed(cents)}セント / はっきり度 ${clarity.toFixed(2)}`;
    $('f-string').textContent = Math.abs(op.c) <= 100 ? `${op.o.s}弦の開放(${noteName(op.o.midi)} ${hzOf(op.o.midi).toFixed(1)}Hz)より ${Math.abs(Math.round(op.c))}セント${op.c < 0 ? '低い' : '高い'}` : 'どの開放弦の高さからも半音以上離れています(合っている弦なら、ここに弦の番号が出ます)';
    if (mic.cur.hz.length === 3) { mic.cur.logged = document.createElement('li'); const log = $('log'); log.prepend(mic.cur.logged); while (log.children.length > 10) log.lastElementChild.remove(); }
    if (mic.cur.logged) mic.cur.logged.textContent = lineOf(summarize(mic.cur));
  }
  function summarize(c) {
    const hz = median(c.hz), midiF = 69 + 12 * Math.log2(hz / 440), midi = Math.round(midiF), op = nearestOpen(hz);
    return { at: c.at, hz: Math.round(hz * 10) / 10, name: noteName(midi), cents: Math.round((midiF - midi) * 100), clarity: Math.round(median(c.cl) * 100) / 100, level: db(Math.max(...c.pk)), n: c.hz.length, lo: Math.round(Math.min(...c.hz) * 10) / 10, hi: Math.round(Math.max(...c.hz) * 10) / 10, open: Math.abs(op.c) <= 100 ? `${op.o.s}弦${signed(Math.round(op.c))}c` : '半音以上離れている' };
  }
  const lineOf = (s) => `${s.at} ${s.name} ${s.hz}Hz(${signed(s.cents)}セント) / 開放弦 ${s.open} / はっきり度 ${s.clarity} / 大きさ ${s.level}dB / ${(s.n * INTERVAL / 1000).toFixed(1)}秒`;
  function finishNote() {
    if (!mic || !mic.cur) return;
    if (mic.cur.hz.length >= 3) { state.notes.push(summarize(mic.cur)); if (state.notes.length > 60) state.notes.shift(); } else state.short = (state.short || 0) + 1;
    mic.cur = null; report();
  }

  $('btn-start').addEventListener('click', async () => {
    $('btn-start').disabled = true;
    try { mic = await openMic(); } catch (e) { state.mic.error = e.name || e.message; $('f-read').textContent = micMessage(e); $('btn-start').disabled = false; note('マイク失敗 ' + state.mic.error); return; }
    state.notes = []; state.frames = 0; state.accepted = 0; state.loud = null; state.short = 0; $('log').textContent = '';
    $('btn-end').disabled = false; $('btn-save').disabled = true;
  });
  $('btn-end').addEventListener('click', closeMic);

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
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); $('f-save').textContent = '共有の画面を出しました。「ファイルに保存」を選ぶと保存できます。'; note('録音を共有'); return; } }
    catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    $('f-save').textContent = '保存を始めました。保存先はブラウザのダウンロードです。'; note('録音を保存');
  });

  // ---------- 結果 ----------
  function report() {
    const s = state, L = [];
    L.push(`【実機検証の結果(6回目)】 版: ${VERSION}`);
    L.push(`端末: ${device} / 画面: ${screen.width}×${screen.height} / ブラウザ: ${(ua.match(/(CriOS|Version|Chrome|Firefox)\/[\d.]+/) || [ua.slice(0, 60)])[0]}`);
    L.push(`マイク: ${s.mic.label || '未使用'}${s.mic.sr ? ` / ${s.mic.sr}Hz / バッファ ${s.mic.buf}` : ''}${s.mic.error ? ' / 失敗=' + s.mic.error : ''}`);
    L.push(`入力の候補: ${s.mic.inputs.join(' / ') || '-'}`);
    L.push(`方式: pitchy 4.1.0(McLeod Pitch Method) / はっきり度 ${CLARITY} 超 / ${MIN_HZ}〜${MAX_HZ}Hz / ${INTERVAL}ミリ秒ごと`);
    L.push(`読み取り: ${s.frames}回のうち採用 ${s.accepted}回 / 0.15秒未満で消えた読み ${s.short || 0}回`);
    L.push(`入力の大きさ: 静かな時 ${s.quiet == null ? '-' : s.quiet + 'dB'} / 読み取れた時の最大 ${s.loud == null ? '-' : s.loud + 'dB'}`);
    L.push(`チューナーアプリとの比較: ${s.answers.tuner || '未回答'}${s.answers.tunerText ? '(' + s.answers.tunerText + ')' : ''} / 物音: ${s.answers.walk || '未回答'} / 弾いた弦と表示: ${s.answers.match || '未回答'}`);
    L.push('--- 読み取った音(時刻 / 音 / 中央のHz(最小〜最大) / ずれ / 開放弦との差 / はっきり度 / 大きさ / 長さ) ---');
    for (const n of s.notes) L.push(`${n.at} ${n.name} ${n.hz}Hz(${n.lo}〜${n.hi}) ${signed(n.cents)}c 開放弦 ${n.open} はっきり度${n.clarity} ${n.level}dB ${(n.n * INTERVAL / 1000).toFixed(1)}秒`);
    L.push('--- 経過 ---');
    L.push(...s.events);
    $('report').value = L.join('\n');
  }
  $('btn-copy').addEventListener('click', async () => {
    report();
    try { await navigator.clipboard.writeText($('report').value); $('f-copy').textContent = 'コピーしました。チャットに貼り付けてください。'; }
    catch (e) { $('report').focus(); $('report').select(); $('f-copy').textContent = '自動でコピーできませんでした。枠の中をすべて選んでコピーしてください。'; }
  });
  report();
})();
