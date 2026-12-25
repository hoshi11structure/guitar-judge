// test.js: 実機検証ページ(7回目)。
// A: 1本ずつ弾いた音を「1回 = 1行、値は1つ」で出せるか。高さの読みは pitchy(McLeod方式)、音へのまとめは notes.js(aubio の notes の設計)。
// B: ふだんどおりに弾いた録音を、同時に鳴る音も読める方式(Basic Pitch、公式パッケージをそのまま使用)で読めるか。iPad での計算時間も測る。
(function () {
  'use strict';
  const { PitchDetector } = self.Pitchy, { NoteTracker } = self.GT_NOTES;
  const $ = (id) => document.getElementById(id);
  const VERSION = '7回目用 (12/27 a)';
  const MAX_REC = 40, MAX_REC_B = 25;
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const OPEN = [{ s: 6, midi: 40 }, { s: 5, midi: 45 }, { s: 4, midi: 50 }, { s: 3, midi: 55 }, { s: 2, midi: 59 }, { s: 1, midi: 64 }];
  const hzOf = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const db = (z) => (z > 1e-7 ? Math.round(20 * Math.log10(z)) : -140);
  const clock = () => new Date().toLocaleTimeString('ja-JP');
  const signed = (n) => (n >= 0 ? '+' : '') + n;

  const ua = navigator.userAgent;
  const device = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : 'その他';
  $('f-device').textContent = `版: ${VERSION} / この端末: ${device}` + (device === 'iPad' ? '' : '(本番で使うのはiPadです。iPadで開き直してください)');

  const state = { events: [], answers: {}, mic: { label: null, inputs: [], sr: null, buf: null, error: null }, notes: [], noise: 0, offs: 0, clip: 0, quiet: null, loud: null, evalText: '', bp: null };
  const log = (text) => { state.events.push(`${clock()} ${text}`); report(); };

  // ---------- 回答 ----------
  const CHOICES = {
    stable: ['変わらなかった', '弾いた後に変わった', '余分な行が出た'],
    walk: ['何も出なかった', '行が出た', '試していない'],
    bp: ['解析は待てる長さだった', '長くて待てない', '途中で止まった・失敗した']
  };
  for (const box of document.querySelectorAll('[data-q]')) {
    const q = box.dataset.q;
    for (const text of CHOICES[q]) {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'radio'; input.name = q; input.value = text;
      input.addEventListener('change', () => { state.answers[q] = text; log(`回答: ${q}=${text}`); });
      label.append(input, text); box.appendChild(label);
    }
  }

  function micMessage(e) {
    const n = (e && e.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'マイクが許可されていません。iPadの「設定」でChrome(またはSafari)のマイクをオンにし、このページを開き直して、聞かれたら「許可」を選んでください。';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'マイクが見つかりませんでした。イヤホンをつなぎ直すか外してから、もう一度押してください。';
    if (n === 'NotReadableError' || n === 'AbortError') return 'マイクをほかのアプリが使っているようです。通話や録音のアプリを閉じてから、もう一度押してください。';
    return 'マイクを使えませんでした(' + (n || (e && e.message) || '理由不明') + ')。ページを開き直してから、もう一度押してください。';
  }

  // ---------- マイク ----------
  // onBlock(raw, filtered, sampleRate): 音のかたまりが届くたびに呼ばれる。filtered は 65〜1400Hz だけを通した音
  let mic = null, lastRec = null;
  async function openMic(onBlock) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('この環境ではマイクを使えません');
    const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const setMode = (m) => { if (navigator.audioSession) { try { navigator.audioSession.type = m; } catch (e) { /* 指定できない端末 */ } } };
    setMode('auto');
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: base }); }
    catch (e) {
      if (e.name !== 'InvalidStateError') throw e;
      setMode('play-and-record'); await new Promise((r) => setTimeout(r, 400));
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
    const sr = ctx.sampleRate, src = ctx.createMediaStreamSource(stream);
    const lowpass = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 1400 }), highpass = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 65 });
    const merger = ctx.createChannelMerger(2), proc = ctx.createScriptProcessor(sr >= 32000 ? 2048 : 1024, 2, 1), mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(merger, 0, 0); src.connect(lowpass); lowpass.connect(highpass); highpass.connect(merger, 0, 1);
    merger.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    const st = track.getSettings ? track.getSettings() : {};
    state.mic.label = track.label; state.mic.sr = sr;
    state.mic.settings = `自動音量調整=${st.autoGainControl} 雑音抑制=${st.noiseSuppression} 反響除去=${st.echoCancellation}`;
    const warn = (t) => { $('f-warn').textContent = t; };
    track.onmute = () => { log('マイクの音が止められた(mute)'); warn('マイクの音が止められました。いったん終えてから、もう一度始めてください。'); };
    track.onunmute = () => log('マイクの音が戻った(unmute)');
    track.onended = () => { log('マイクが切れた(ended)'); warn('マイクが切れました。いったん終えてから、もう一度始めてください。'); };
    const m = { ctx, stream, src, proc, sr, rec: [], recLen: 0, max: MAX_REC };
    proc.onaudioprocess = (ev) => {
      const raw = ev.inputBuffer.getChannelData(0), fil = ev.inputBuffer.getChannelData(1);
      if (m.recLen < m.max * sr) { m.rec.push(Float32Array.from(raw)); m.recLen += raw.length; }
      onBlock(raw, fil, sr);
    };
    log(`マイク開始: ${track.label} / ${sr}Hz / ${state.mic.settings}`);
    return m;
  }
  function closeMic() {
    if (!mic) return null;
    mic.proc.onaudioprocess = null; mic.src.disconnect(); mic.proc.disconnect();
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.ctx.close().catch(() => {});
    const rec = mic.rec.length ? { chunks: mic.rec, len: mic.recLen, sr: mic.sr } : null;
    mic = null;
    if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; } catch (e) { /* 指定できない端末 */ } }
    log('マイク停止');
    return rec;
  }
  function meter(raw) {
    let pk = 0, sq = 0;
    for (let i = 0; i < raw.length; i++) { const a = Math.abs(raw[i]); if (a > pk) pk = a; sq += raw[i] * raw[i]; }
    if (pk >= 0.98) { state.clip++; $('f-warn').textContent = '音が大きすぎて割れています。iPadを少し離してください。'; }
    $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (db(pk) + 80) * 1.25)) + '%';
    return pk;
  }

  // ---------- A. 1本ずつ弾く ----------
  let A = null;
  function positions(midi) {       // その高さが出せる場所(標準の調弦、12フレットまで)
    const out = [];
    for (const o of OPEN) { const f = midi - o.midi; if (f >= 0 && f <= 12) out.push(f === 0 ? `${o.s}弦の開放` : `${o.s}弦${f}フレット`); }
    return out;
  }
  function describe(n) {
    const pos = positions(n.midi);
    return `${noteName(n.midi)} ${n.hz.toFixed(1)}Hz(${signed(n.cents)}セント)` + (pos.length ? ` / ${pos.join('・')}` : '');
  }
  function onBlockA(raw, fil, sr) {
    const a = A; if (!a) return;
    const pk = meter(raw); a.total += raw.length;
    if (pk > a.peak) a.peak = pk;
    // 10ミリ秒ごとの音量(65〜1400Hz)
    const subs = [];
    for (let i = 0; i < fil.length; i++) { a.acc += fil[i] * fil[i]; if (++a.cnt === a.subLen) { subs.push(20 * Math.log10(Math.sqrt(a.acc / a.subLen) + 1e-9)); a.acc = 0; a.cnt = 0; } }
    a.quietHist.push(...subs); if (a.quietHist.length > 300) a.quietHist.splice(0, a.quietHist.length - 300);
    // 直近の波形(約0.1秒)から高さを読む
    a.buf.copyWithin(0, fil.length); a.buf.set(fil, a.buf.length - fil.length);
    const [hz, clarity] = a.total >= a.buf.length ? a.det.findPitch(a.buf, sr) : [0, 0];
    const t = a.total / sr;
    for (const e of a.tracker.push({ t, hz, clarity, sub: subs, dt: a.subLen / sr })) {
      if (e.type === 'note') {
        const n = { at: clock(), onset: Math.round(e.onset * 100) / 100, hz: e.hz, midi: e.midi, cents: e.cents, clarity: Math.round(e.clarity * 100) / 100, level: Math.round(e.level), how: e.how, wait: Math.round((e.t - e.onset) * 1000) };
        state.notes.push(n); if (state.notes.length > 80) state.notes.shift();
        if (state.loud == null || n.level > state.loud) state.loud = n.level;
        $('note').textContent = describe(n);
        $('f-read').textContent = '鳴っています(次に弾くまで、この表示は変わりません)';
        if (n.level < -52) $('f-warn').textContent = '音が小さめです。iPadをギターに近づけてください。';
        const li = document.createElement('li'); li.textContent = `${n.at} ${describe(n)} / 大きさ ${n.level}dB`;
        const ul = $('log'); ul.prepend(li); while (ul.children.length > 12) ul.lastElementChild.remove();
        report();
      } else if (e.type === 'off') { state.offs++; $('f-read').textContent = '鳴り終わりました(表示は最後に弾いた音のままです)'; }
      else if (e.type === 'noise') state.noise = a.tracker.noise;
    }
    if (++a.blocks % 4 === 0) {
      const s = a.quietHist.slice().sort((x, y) => x - y); state.quiet = s.length ? Math.round(s[Math.floor(s.length * 0.1)]) : null;
      $('f-level').textContent = `入力: 今 ${db(pk)}dB / 静かな時 ${state.quiet == null ? '-' : state.quiet + 'dB'}`;
    }
  }
  // 6弦から1弦へ1回ずつ弾いた、という前提で採点する(順番どおりに見つかった数、余分な行の数)
  function evaluate() {
    const ns = state.notes; let i = 0; const got = [];
    for (const o of OPEN) {
      let found = null;
      for (let k = i; k < ns.length; k++) { const c = 1200 * Math.log2(ns[k].hz / hzOf(o.midi)); if (Math.abs(c) <= 50) { found = { k, c: Math.round(c) }; break; } }
      if (found) { i = found.k + 1; got.push(`${o.s}弦○(${signed(found.c)}セント)`); } else got.push(`${o.s}弦×`);
    }
    const ok = got.filter((g) => g.includes('○')).length, extra = ns.length - ok;
    const off = ns.filter((n) => OPEN.every((o) => Math.abs(1200 * Math.log2(n.hz / hzOf(o.midi))) > 50)).length;
    state.evalText = `6本のうち ${ok}本が正しく出た / 出た行は ${ns.length}行(開放弦と合わない行・重なった行 ${extra}) / ${got.join(' ')}` + (off ? ` / 開放弦の高さから半音近く離れた行が ${off}行(調弦がずれているか、別の音を拾っています)` : '');
    $('f-eval').textContent = (ok === 6 && extra === 0 ? '合格: ' : '不合格: ') + state.evalText;
  }
  $('btn-start').addEventListener('click', async () => {
    $('btn-start').disabled = true; $('btn-rec').disabled = true; $('f-warn').textContent = '';
    state.notes = []; state.noise = 0; state.offs = 0; state.clip = 0; state.loud = null; state.evalText = ''; $('log').textContent = ''; $('f-eval').textContent = ''; $('note').textContent = '–';
    try {
      mic = await openMic(onBlockA);
      const sr = mic.sr, N = sr >= 32000 ? 4096 : 2048;      // 約0.1秒ぶん
      state.mic.buf = N;
      A = { det: PitchDetector.forFloat32Array(N), buf: new Float32Array(N), tracker: new NoteTracker(N / sr), subLen: Math.round(sr * 0.01), acc: 0, cnt: 0, total: 0, blocks: 0, peak: 0, quietHist: [] };
    } catch (e) { state.mic.error = e.name || e.message; $('f-read').textContent = micMessage(e); $('btn-start').disabled = false; $('btn-rec').disabled = false; log('マイク失敗 ' + state.mic.error); return; }
    $('f-read').textContent = '弾いてください'; $('btn-end').disabled = false;
  });
  $('btn-end').addEventListener('click', () => {
    if (A) state.noise = A.tracker.noise;
    A = null; const rec = closeMic(); if (rec && !state.bp) lastRec = rec;
    evaluate();
    $('btn-start').disabled = false; $('btn-rec').disabled = false; $('btn-end').disabled = true; $('btn-save').disabled = !lastRec; report();
  });

  // ---------- B. 録音から読み取る(Basic Pitch) ----------
  let bpLib = null, bpModel = null;
  function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('読み込み失敗: ' + src)); document.head.appendChild(s); }); }
  async function resample(x, sr, to) {
    const Off = self.OfflineAudioContext || self.webkitOfflineAudioContext;
    const off = new Off(1, Math.ceil((x.length * to) / sr), to), b = off.createBuffer(1, x.length, sr);
    b.getChannelData(0).set(x);
    const s = off.createBufferSource(); s.buffer = b; s.connect(off.destination); s.start();
    return (await off.startRendering()).getChannelData(0);
  }
  $('btn-rec').addEventListener('click', async () => {
    $('btn-rec').disabled = true; $('btn-start').disabled = true; $('bp-list').textContent = ''; $('f-warn').textContent = '';
    try { mic = await openMic((raw) => { meter(raw); if (mic) $('f-bp').textContent = `録音中… ${(mic.recLen / mic.sr).toFixed(0)}秒(最大${MAX_REC_B}秒)`; if (mic && mic.recLen >= MAX_REC_B * mic.sr) $('btn-analyze').click(); }); mic.max = MAX_REC_B; }
    catch (e) { state.mic.error = e.name || e.message; $('f-bp').textContent = micMessage(e); $('btn-rec').disabled = false; $('btn-start').disabled = false; log('マイク失敗 ' + state.mic.error); return; }
    $('btn-analyze').disabled = false;
  });
  $('btn-analyze').addEventListener('click', async () => {
    if (!mic) return;
    $('btn-analyze').disabled = true;
    const rec = closeMic();
    if (!rec || rec.len < rec.sr) { $('f-bp').textContent = '録音が短すぎます。もう一度録音してください。'; $('btn-rec').disabled = false; $('btn-start').disabled = false; return; }
    lastRec = rec; $('btn-save').disabled = false;
    const info = state.bp = { sec: Math.round((rec.len / rec.sr) * 10) / 10, sr: rec.sr, load: null, calc: null, backend: null, notes: [], error: null };
    try {
      const t0 = performance.now();
      $('f-bp').textContent = '読み取りの準備をしています(初回は約2MBを読み込みます)…';
      if (!bpLib) { await loadScript('vendor/basic-pitch.js?v=1227a'); bpLib = self.BasicPitchLib; }
      if (!bpModel) bpModel = new bpLib.BasicPitch('vendor/basic-pitch-model/model.json');
      const x = new Float32Array(rec.len); let o = 0; for (const c of rec.chunks) { x.set(c, o); o += c.length; }
      const y = await resample(x, rec.sr, 22050);
      info.load = Math.round(performance.now() - t0);
      const t1 = performance.now(), frames = [], onsets = [], contours = [];
      await bpModel.evaluateModel(y, (f, on, c) => { frames.push(...f); onsets.push(...on); contours.push(...c); }, (p) => { $('f-bp').textContent = `録音を読み取っています… ${Math.round(p * 100)}%`; });
      // 後処理の設定は、公式の関数が用意している引数だけで決めた:
      //   弾き始め 0.5 / 鳴り 0.3 / 最短 11 フレーム(約0.13秒) … 公式 Python 版の既定値
      //   73〜1400Hz だけ見る(ギターの音域) / 弾き始めの推定を足さない / 弾き始めのない音を足さない … 本物のギターの録音で比べて選んだ(監査の結果に記録)
      const evs = bpLib.noteFramesToTime(bpLib.addPitchBendsToNoteEvents(contours, bpLib.outputToNotesPoly(frames, onsets, 0.5, 0.3, 11, false, 1400, 73, false)));
      info.calc = Math.round(performance.now() - t1);
      try { info.backend = bpLib.getBackend(); } catch (e) { info.backend = '不明'; }
      info.notes = evs.map((n) => ({ t: Math.round(n.startTimeSeconds * 100) / 100, d: Math.round(n.durationSeconds * 100) / 100, midi: n.pitchMidi, amp: Math.round(n.amplitude * 100) / 100 })).sort((a, b) => a.t - b.t || a.midi - b.midi);
      // 0.05秒以内に始まった音は「同時」としてまとめて見せる
      const groups = [];
      for (const n of info.notes) { const g = groups[groups.length - 1]; if (g && n.t - g.t <= 0.05) g.notes.push(n); else groups.push({ t: n.t, notes: [n] }); }
      const ul = $('bp-list'); ul.textContent = '';
      for (const g of groups) { const li = document.createElement('li'); li.textContent = `${g.t.toFixed(2)}秒  ${g.notes.map((n) => noteName(n.midi)).join(' + ')}`; ul.appendChild(li); }
      // 「6弦から1弦へ1回ずつ」を弾いた前提での採点: 順番どおりに見つかった数と、それ以外の音の数
      let i = 0; const got = []; const used = new Set();
      for (const op of OPEN) { let k = -1; for (let j = i; j < info.notes.length; j++) if (info.notes[j].midi === op.midi) { k = j; break; } if (k >= 0) { used.add(k); i = k + 1; got.push(`${op.s}弦○`); } else got.push(`${op.s}弦×`); }
      const found = [...used].map((k) => info.notes[k]), rest = info.notes.filter((n, k) => !used.has(k));
      const harm = rest.filter((n) => found.some((f) => Math.abs(n.t - f.t) < 0.15 && [12, 19, 24, 28].includes(n.midi - f.midi))).length;
      info.evalText = `6本のうち ${used.size}本を読み取れた(${got.join(' ')}) / そのほかの音 ${rest.length}個(うち、弾いた音の1オクターブ上などの倍音の高さ ${harm}個)`;
      $('f-bp').textContent = `${info.evalText}。${info.sec}秒の録音、準備 ${(info.load / 1000).toFixed(1)}秒、解析 ${(info.calc / 1000).toFixed(1)}秒。`;
      log(`録音を解析: ${info.sec}秒 → ${info.notes.length}音 / 準備 ${info.load}ms 解析 ${info.calc}ms / ${info.backend}`);
    } catch (e) { info.error = (e && (e.message || e.name)) || String(e); $('f-bp').textContent = '読み取りに失敗しました(' + info.error + ')。「結果をコピー」で記録を送ってください。'; log('解析失敗 ' + info.error); }
    $('btn-rec').disabled = false; $('btn-start').disabled = false; report();
  });

  // ---------- 録音の保存(任意) ----------
  function wavBlob(r) {
    const buf = new ArrayBuffer(44 + r.len * 2), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + r.len * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, r.sr, true); v.setUint32(28, r.sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, r.len * 2, true);
    let o = 44;
    for (const c of r.chunks) for (let i = 0; i < c.length && o < buf.byteLength; i++) { v.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true); o += 2; }
    return new Blob([buf], { type: 'audio/wav' });
  }
  $('btn-save').addEventListener('click', async () => {
    if (!lastRec) return;
    const file = new File([wavBlob(lastRec)], 'guitar-test.wav', { type: 'audio/wav' });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); $('f-save').textContent = '共有の画面を出しました。「ファイルに保存」を選ぶと保存できます。'; log('録音を共有'); return; } }
    catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    $('f-save').textContent = '保存を始めました。保存先はブラウザのダウンロードです。'; log('録音を保存');
  });

  // ---------- 結果 ----------
  function report() {
    const s = state, L = [];
    L.push(`【実機検証の結果(7回目)】 版: ${VERSION}`);
    L.push(`端末: ${device} / 画面: ${screen.width}×${screen.height} / ブラウザ: ${(ua.match(/(CriOS|Version|Chrome|Firefox)\/[\d.]+/) || [ua.slice(0, 60)])[0]}`);
    L.push(`マイク: ${s.mic.label || '未使用'}${s.mic.sr ? ` / ${s.mic.sr}Hz` : ''}${s.mic.buf ? ` / バッファ ${s.mic.buf}` : ''}${s.mic.settings ? ' / ' + s.mic.settings : ''}${s.mic.error ? ' / 失敗=' + s.mic.error : ''}`);
    L.push(`入力の候補: ${s.mic.inputs.join(' / ') || '-'}`);
    L.push(`A(1本ずつ): ${s.evalText || '未実施'}`);
    L.push(`A: 出た行 ${s.notes.length} / 物音として捨てた ${s.noise} / 音割れ ${s.clip}回 / 静かな時 ${s.quiet == null ? '-' : s.quiet + 'dB'} / 弾いた音の最大 ${s.loud == null ? '-' : s.loud + 'dB'}`);
    L.push(`A の回答: 値=${s.answers.stable || '未回答'} / 物音=${s.answers.walk || '未回答'}`);
    L.push('--- A で出た行(時刻 / 弾き始めからの秒 / 音 / Hz / ずれ / はっきり度 / 大きさ / 見つけ方 / 確定までの時間) ---');
    for (const n of s.notes) L.push(`${n.at} ${n.onset}s ${noteName(n.midi)} ${n.hz.toFixed(1)}Hz ${signed(n.cents)}c ${n.clarity} ${n.level}dB ${n.how} ${n.wait}ms`);
    const b = s.bp;
    L.push(`B(録音から読み取る): ${!b ? '未実施' : b.error ? '失敗=' + b.error : `${b.evalText || ''} / ${b.sec}秒(${b.sr}Hz) → ${b.notes.length}音 / 準備 ${b.load}ms / 解析 ${b.calc}ms / 計算方式 ${b.backend}`} / 回答: ${s.answers.bp || '未回答'}`);
    if (b && b.notes.length) L.push('B の音(秒:音): ' + b.notes.map((n) => `${n.t}:${noteName(n.midi)}`).join(' '));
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
