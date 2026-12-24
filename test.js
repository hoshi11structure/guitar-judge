// test.js: 実機検証ページ。動画の再生、マイク、ギターの聞き取りを確かめ、結果を文章にまとめる
(function () {
  'use strict';
  const D = self.GT_DSP;
  const $ = (id) => document.getElementById(id);
  const log = { events: [] };
  const note = (text) => { log.events.push(`${new Date().toLocaleTimeString('ja-JP')} ${text}`); report(); };
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

  // ---------- 環境 ----------
  const env = {
    ua: navigator.userAgent,
    standalone: !!(navigator.standalone || (self.matchMedia && matchMedia('(display-mode: standalone)').matches)),
    wakeLock: 'wakeLock' in navigator,
    audioSession: 'audioSession' in navigator,
    screen: `${innerWidth}×${innerHeight}`
  };

  // ---------- 1. 動画 ----------
  let player = null, playAsked = 0, tappedDirect = false;
  const video = { id: null, ready: false, scripted: '未実施', blocked: false, error: null, rates: null };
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
    video.id = id; video.ready = false; video.error = null; video.scripted = '未実施'; video.blocked = false;
    $('f-video').textContent = '動画: 読み込んでいます…';
    try { await loadApi(); } catch (e) { $('f-video').textContent = '動画: YouTubeのプレーヤーを読み込めませんでした。通信を確かめてください。'; note('YouTubeのAPIを読み込めない'); return; }
    if (player && player.destroy) player.destroy();
    player = new self.YT.Player('player', {
      videoId: id,
      playerVars: { playsinline: 1, rel: 0 },
      events: {
        onReady: () => {
          video.ready = true;
          try { video.rates = player.getAvailablePlaybackRates(); } catch (e) { video.rates = null; }
          for (const b of ['btn-play', 'btn-pause', 'sel-rate']) $(b).disabled = false;
          $('f-video').textContent = '動画: 準備できました。動画には触らず「ボタンで再生する」を押してください。';
          note('動画の準備完了');
        },
        onStateChange: (e) => {
          const S = self.YT.PlayerState;
          if (e.data === S.PLAYING) {
            const since = performance.now() - playAsked;
            if (playAsked && since < 4000) {
              video.scripted = tappedDirect ? '動画を直接タップした後なら、ボタンで再生できた' : 'ボタンだけで再生できた';
              $('f-video').textContent = '動画: ' + video.scripted;
              note(video.scripted + `(${Math.round(since)}ms)`);
              playAsked = 0;
            } else if (!playAsked) {
              tappedDirect = true;
              note('動画が直接の操作で再生された');
            }
          }
        },
        onAutoplayBlocked: () => { video.blocked = true; note('ブラウザがボタンからの再生を止めた(onAutoplayBlocked)'); },
        onError: (e) => {
          video.error = e.data;
          const why = e.data === 101 || e.data === 150 ? 'この動画は埋め込みが許可されていません' : e.data === 100 ? '動画が見つかりません(削除・非公開)' : `再生エラー(${e.data})`;
          $('f-video').textContent = '動画: ' + why;
          note(why);
        }
      }
    });
  });
  $('btn-play').addEventListener('click', () => {
    if (!player) return;
    playAsked = performance.now();
    player.playVideo();
    setTimeout(() => {
      if (playAsked) {
        video.scripted = tappedDirect ? '直接タップした後でも、ボタンでは再生できなかった' : 'ボタンだけでは再生できなかった';
        $('f-video').textContent = '動画: ' + video.scripted + '。動画を直接1回タップしてから、もう一度ボタンを押してください。';
        note(video.scripted);
        playAsked = 0;
      }
    }, 4000);
  });
  $('btn-pause').addEventListener('click', () => { if (player) player.pauseVideo(); });
  $('sel-rate').addEventListener('change', (e) => {
    if (!player) return;
    const want = parseFloat(e.target.value);
    player.setPlaybackRate(want);
    setTimeout(() => { let got = null; try { got = player.getPlaybackRate(); } catch (err) { /* 取得できない */ } note(`速さ ${want * 100}% を指定 → 実際は ${got == null ? '不明' : got * 100 + '%'}`); }, 800);
  });

  // ---------- 2. マイク ----------
  let ctx = null, mic = null, an = null, judge = null, stringIdx = -1;
  const micInfo = { label: null, settings: null, inputs: [], session: '', sr: null, error: null };
  const strings = { result: [] };
  const bleed = { quiet: null, withVideo: null };
  let levelNow = 0, levelPeakWindow = [];

  async function openMic(deviceId) {
    if (mic) { mic.proc.onaudioprocess = null; mic.src.disconnect(); mic.proc.disconnect(); mic.stream.getTracks().forEach((t) => t.stop()); mic = null; }
    const want = $('sel-session').value;
    if (navigator.audioSession && want) { try { navigator.audioSession.type = want; micInfo.session = want; } catch (e) { micInfo.session = want + '(設定できず)'; } } else micInfo.session = want ? want + '(この端末では指定不可)' : '指定なし';
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId) audio.deviceId = { exact: deviceId };
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    if (!ctx) ctx = new (self.AudioContext || self.webkitAudioContext)();
    if (ctx.state === 'suspended') await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    mic = { stream, src, proc };
    const track = stream.getAudioTracks()[0];
    micInfo.label = track.label || '(名前なし)';
    micInfo.settings = track.getSettings ? track.getSettings() : {};
    micInfo.sr = ctx.sampleRate;
    an = new D.StreamAnalyzer(ctx.sampleRate);
    an.onOnset = (o, test) => { if (judge && stringIdx >= 0) judge.onset(o.t, test); };
    proc.onaudioprocess = (ev) => {
      const x = ev.inputBuffer.getChannelData(0);
      an.push(x);
      levelNow = an.level;
      levelPeakWindow.push(an.level);
      if (levelPeakWindow.length > 400) levelPeakWindow.shift();
      pitchFrom(x);
    };
    const devs = await navigator.mediaDevices.enumerateDevices();
    micInfo.inputs = devs.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || '(名前なし)' }));
    const sel = $('sel-in'); sel.textContent = '';
    for (const d of micInfo.inputs) { const o = document.createElement('option'); o.value = d.id; o.textContent = d.label; if (d.label === micInfo.label) o.selected = true; sel.appendChild(o); }
    sel.disabled = micInfo.inputs.length < 2;
    for (const b of ['btn-strings', 'btn-bleed']) $(b).disabled = false;
    $('f-mic').textContent = `マイク: 「${micInfo.label}」を使用中。入力の候補は${micInfo.inputs.length}個(${micInfo.inputs.map((d) => d.label).join(' / ')})`;
    note(`マイク開始: ${micInfo.label} / 音声モード: ${micInfo.session}`);
  }
  $('btn-mic').addEventListener('click', async () => {
    try { await openMic(null); $('btn-mic').textContent = 'マイクを使い直す'; }
    catch (e) { micInfo.error = e && e.name ? e.name : String(e); $('f-mic').textContent = `マイク: 使えませんでした(${micInfo.error})。ブラウザの設定でマイクを許可してください。`; note('マイク失敗: ' + micInfo.error); }
  });
  $('sel-in').addEventListener('change', async (e) => {
    try { await openMic(e.target.value); } catch (err) { $('f-mic').textContent = `マイク: 切り替えられませんでした(${err && err.name})`; note('マイク切り替え失敗: ' + (err && err.name)); }
  });
  $('sel-session').addEventListener('change', async () => { if (mic) { try { await openMic($('sel-in').disabled ? null : $('sel-in').value); } catch (e) { note('音声モードの切り替え失敗'); } } });

  // 入力の大きさ
  (function meter() {
    const db = levelNow > 0 ? 20 * Math.log10(levelNow) : -100;
    $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (db + 70) * 1.6)) + '%';
    requestAnimationFrame(meter);
  })();

  // ---------- 3. 音の高さ ----------
  let lastPitchAt = 0;
  function pitchFrom(x) {
    const now = performance.now();
    if (now - lastPitchAt < 120) return;
    lastPitchAt = now;
    const sr = ctx.sampleRate, n = x.length;
    let rms = 0;
    for (let i = 0; i < n; i++) rms += x[i] * x[i];
    rms = Math.sqrt(rms / n);
    if (rms < 0.004) { $('pitch').textContent = '–'; return; }
    const lo = Math.floor(sr / 1000), hi = Math.min(n - 1, Math.floor(sr / 70));
    let best = 0, bestLag = 0, r0 = 0;
    for (let i = 0; i < n; i++) r0 += x[i] * x[i];
    const acf = new Float32Array(hi + 2);
    for (let lag = lo; lag <= hi + 1; lag++) {
      let s = 0;
      for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
      acf[lag] = s / r0;
    }
    for (let lag = lo + 1; lag <= hi; lag++) {
      if (acf[lag] > acf[lag - 1] && acf[lag] >= acf[lag + 1] && acf[lag] > 0.55 && acf[lag] > best + 0.05) { best = acf[lag]; bestLag = lag; }
    }
    if (!bestLag) { $('pitch').textContent = '–'; return; }
    const a = acf[bestLag - 1], b = acf[bestLag], c = acf[bestLag + 1];
    const lag = bestLag + (a - c) / (2 * (a - 2 * b + c) || 1);
    const midi = 69 + 12 * Math.log2(sr / lag / 440);
    const near = Math.round(midi), cents = Math.round((midi - near) * 100);
    $('pitch').textContent = `${noteName(near)} ${cents >= 0 ? '+' : ''}${cents}`;
  }

  // 開放弦テスト(判定エンジンそのものを使う)
  const OPEN = [40, 45, 50, 55, 59, 64];
  function paintStrings() {
    const el = $('strings').children;
    for (let i = 0; i < 6; i++) el[i].className = strings.result[i] === true ? 'ok' : strings.result[i] === false ? 'ng' : i === stringIdx ? 'now' : '';
  }
  $('btn-strings').addEventListener('click', () => {
    strings.result = [];
    const notes = OPEN.map((m, i) => ({ id: i, t: i * 2, d: 1, midi: m }));
    judge = new D.FollowJudge(notes, { lookahead: 0 });
    stringIdx = 0;
    judge.onChange = () => {
      for (let i = 0; i < 6; i++) { const r = judge.results.get(i); if (r) strings.result[i] = r.state === 'hit'; }
      stringIdx = judge.done ? -1 : judge.idx;
      paintStrings();
      if (judge.done) { $('btn-skip').disabled = true; note('開放弦テスト: ' + strings.result.map((ok, i) => `${6 - i}弦${ok ? '○' : '×'}`).join(' ')); }
    };
    $('btn-skip').disabled = false;
    paintStrings();
  });
  $('btn-skip').addEventListener('click', () => { if (judge && !judge.done) judge.skip(); });

  // 音漏れ: 動画を流したまま弾かずに 5 秒、入力の大きさを測る
  $('btn-bleed').addEventListener('click', () => {
    levelPeakWindow = [];
    $('f-bleed').textContent = '測っています… ギターは弾かないでください';
    $('btn-bleed').disabled = true;
    const before = an.onOnset; let onsets = 0;
    an.onOnset = () => { onsets++; };
    setTimeout(() => {
      an.onOnset = before;
      const v = levelPeakWindow.slice().sort((a, b) => a - b);
      const med = v[v.length >> 1] || 0, max = v[v.length - 1] || 0;
      const db = (z) => (z > 0 ? Math.round(20 * Math.log10(z)) : -100);
      const playing = player && self.YT && player.getPlayerState && player.getPlayerState() === self.YT.PlayerState.PLAYING;
      bleed.withVideo = `中央 ${db(med)}dB / 最大 ${db(max)}dB / 音の立ち上がり ${onsets}回 / 動画は${playing ? '再生中' : '止まっていた'}`;
      $('f-bleed').textContent = '音漏れ: ' + bleed.withVideo + (onsets > 3 ? '。マイクが動画の音を拾っている可能性があります。' : '。動画の音はほぼ拾っていません。');
      $('btn-bleed').disabled = false;
      note('音漏れ測定: ' + bleed.withVideo);
    }, 5000);
  });

  // ---------- 4. 結果 ----------
  const answer = (name) => { const el = document.querySelector(`input[name="${name}"]:checked`); return el ? el.value : '未回答'; };
  function report() {
    const s = micInfo.settings || {};
    const lines = [
      '【実機検証の結果】',
      `ブラウザ: ${env.ua}`,
      `画面: ${env.screen} / ホーム画面から起動: ${env.standalone ? 'はい' : 'いいえ'} / 画面消灯防止: ${env.wakeLock ? '使える' : '使えない'} / 音声モード指定: ${env.audioSession ? '使える' : '使えない'}`,
      `動画ID: ${video.id || '未入力'} / エラー: ${video.error == null ? 'なし' : video.error}`,
      `ボタンからの再生: ${video.scripted}${video.blocked ? '(ブラウザが再生を止めた通知あり)' : ''}`,
      `選べる速さ: ${video.rates ? video.rates.join(', ') : '不明'}`,
      `広告: ${answer('ads')}`,
      `使ったマイク: ${micInfo.label || '未使用'}${micInfo.error ? '(失敗: ' + micInfo.error + ')' : ''}`,
      `入力の候補: ${micInfo.inputs.map((d) => d.label).join(' / ') || '不明'}`,
      `マイクの設定: ${micInfo.sr || '?'}Hz / エコー除去 ${s.echoCancellation} / 雑音除去 ${s.noiseSuppression} / 自動音量 ${s.autoGainControl} / 音声モード ${micInfo.session || '指定なし'}`,
      `マイク開始後の動画の音: ${answer('sound')}`,
      `本体マイクに切り替えた後: ${answer('sound2')}`,
      `開放弦テスト: ${strings.result.length ? OPEN.map((m, i) => `${6 - i}弦${strings.result[i] === true ? '○' : strings.result[i] === false ? '×' : '未'}`).join(' ') : '未実施'}`,
      `音漏れ: ${bleed.withVideo || '未実施'}`,
      '--- 経過 ---',
      ...log.events.slice(-40)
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
