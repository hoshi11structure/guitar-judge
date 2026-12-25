// notes.js: 高さの読み(pitchy)を「1回弾いた = 1つの音」にまとめる層。
//
// 参照した設計: aubio の notes(弾き始めで音を区切り、その音の高さを1つ決める。音が始まってから
// 10dB 下がったら音を終える。最小間隔 0.03 秒)。aubio は GPL なのでコードは写さず、設計と既定値だけ合わせた。
//
// 値の出どころ:
//   releaseDrop 10dB … aubio notes の既定値
//   silence -90dB   … aubio notes の既定値
//   clarity 0.9     … @chordbook/tuner の既定値(pitchy のはっきり度)
//   minHz / maxHz   … こちらで決めた(ギターの音域。6弦を1音下げた 73Hz 〜 1弦19フレット 988Hz を含む)
//   onsetRise, confirm, tolerance, pendingMax, refractory … こちらで決めた値。本物のギターの録音で確かめて選んだ(監査の結果に記録)
//
// 音の始まりは2通りで見つける。
//   (1) 弾き始め: 音量が直前 0.1 秒の最大より onsetRise 以上はね上がった時。その後、同じ高さの読みが confirm 回そろったら音として確定する。
//   (2) 高さの変わり目: 音が鳴っている間に、別の高さの読みが confirm 回そろった時(同じ弦で次の音を弾くと、音量は上がらないことがある)。
// 音が終わった後(始まりから 10dB 下がった後)の読みは、次の弾き始めまで使わない。余韻や共鳴を新しい音にしないため。
(function (root) {
  'use strict';
  const DEFAULTS = {
    clarity: 0.9, minHz: 65, maxHz: 1400,
    releaseDrop: 10, silence: -90,
    onsetRise: 3,        // dB。弾き始めとみなす音量のはね上がり(直前 0.1 秒の最大に対して)
    refractory: 0.05,    // 秒。弾き始めを続けて数えない間隔(aubio の最小間隔は 0.03。読みの間隔が 0.05 なのでそれに合わせた)
    confirm: 3,          // 同じ高さの読みが何回そろえば確定するか
    tolerance: 50,       // セント。「同じ高さ」とみなす幅
    change: 80,          // セント。「別の高さ」とみなす差
    pendingMax: 0.6,     // 秒。弾き始めの後、この時間内に高さが決まらなければ物音として捨てる
    settle: 0.5          // 弾き始めの後、読みを使い始めるまでの待ち(バッファの長さに対する割合)。前の音が混ざった読みを避ける
  };
  const cents = (a, b) => 1200 * Math.log2(a / b);
  const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];

  class NoteTracker {
    // bufferSec: 高さを読む時に使う波形の長さ(秒)
    constructor(bufferSec, opts) {
      this.p = Object.assign({}, DEFAULTS, opts || {});
      this.bufferSec = bufferSec;
      this.levels = [];              // 直近の音量(dB)。{ t, v }
      this.state = 'idle';           // idle(音なし) / pending(弾き始めの後、高さ待ち) / on(音が鳴っている)
      this.note = null; this.pend = null; this.cand = [];
      this.lastOnset = -1; this.noise = 0;
    }
    // frame: { t: 終わりの時刻(秒), hz, clarity, sub: [この間の音量(dB)の列], dt: sub の1つ分の長さ(秒) }
    // 戻り値: 起きたことの配列。{ type: 'note' | 'off' | 'noise', ... }
    push(frame) {
      const p = this.p, out = [], n = frame.sub.length;
      // --- 音量の列を1つずつ見て、弾き始めを探す ---
      for (let k = 0; k < n; k++) {
        const t = frame.t - (n - k) * frame.dt, v = frame.sub[k];
        let base = -Infinity;
        for (const l of this.levels) if (l.t >= t - 0.12 && l.t < t - 0.015 && l.v > base) base = l.v;
        this.levels.push({ t, v });
        if (this.levels.length > 60) this.levels.shift();
        if (base > -Infinity && v > p.silence && v - base >= p.onsetRise && t - this.lastOnset >= p.refractory) {
          this.lastOnset = t;
          if (this.state === 'on') { out.push({ type: 'off', t, reason: '次の弾き始め' }); this.note = null; }
          if (this.state === 'pending') this.noise++;          // 前の弾き始めは高さが決まらないまま次が来た
          this.state = 'pending'; this.pend = { t, reads: [], peak: v }; this.cand = [];
        }
        if (this.state === 'pending' && t - this.pend.t < 0.1 && v > this.pend.peak) this.pend.peak = v;
        if (this.state === 'on') {
          if (t - this.note.onset < 0.1 && v > this.note.startLevel) this.note.startLevel = v;
          this.note.level = v;
        }
      }
      const now = frame.t, ok = frame.clarity > p.clarity && frame.hz > p.minHz && frame.hz < p.maxHz;
      // --- 弾き始めの後: 同じ高さの読みがそろうのを待つ ---
      if (this.state === 'pending') {
        if (now - this.pend.t >= this.bufferSec * p.settle) {
          if (ok) {
            const r = this.pend.reads;
            if (r.length && Math.abs(cents(frame.hz, r[r.length - 1])) > p.tolerance) r.length = 0;
            r.push(frame.hz);
            if (r.length >= p.confirm) { this._start(out, this.pend.t, median(r.slice(-p.confirm)), frame.clarity, this.pend.peak, now, '弾き始め'); return out; }
          } else this.pend.reads.length = 0;
        }
        if (this.state === 'pending' && now - this.pend.t > p.pendingMax) { this.state = 'idle'; this.pend = null; this.noise++; out.push({ type: 'noise', t: now }); }
        return out;
      }
      // --- 音が鳴っている間 ---
      if (this.state === 'on') {
        // 始まりから releaseDrop 下がったら終わり。以後の読みは次の弾き始めまで使わない
        const recent = this.levels.filter((l) => l.t > now - 0.05).map((l) => l.v);
        if (recent.length && Math.max(...recent) <= this.note.startLevel - p.releaseDrop) {
          out.push({ type: 'off', t: now, reason: '音量が下がった' }); this.state = 'idle'; this.note = null; this.cand = []; return out;
        }
        if (ok && Math.abs(cents(frame.hz, this.note.hz)) > p.change) {
          const c = this.cand;
          if (c.length && Math.abs(cents(frame.hz, c[c.length - 1].hz)) > p.tolerance) c.length = 0;
          c.push({ hz: frame.hz, t: now });
          if (c.length >= p.confirm) {
            const t0 = Math.max(this.note.onset + 0.02, c[0].t - this.bufferSec * p.settle), level = Math.max(...recent, this.note.level);
            out.push({ type: 'off', t: t0, reason: '高さが変わった' });
            this._start(out, t0, median(c.map((x) => x.hz)), frame.clarity, level, now, '高さの変わり目');
          }
        } else this.cand = [];
      }
      return out;
    }
    _start(out, onset, hz, clarity, level, now, how) {
      const midiF = 69 + 12 * Math.log2(hz / 440), midi = Math.round(midiF);
      this.note = { onset, hz, startLevel: level, level };
      this.state = 'on'; this.pend = null; this.cand = [];
      out.push({ type: 'note', onset, t: now, hz, midi, cents: Math.round((midiF - midi) * 100), clarity, level, how });
    }
  }

  const api = { NoteTracker, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GT_NOTES = api;
})(typeof self !== 'undefined' ? self : this);
