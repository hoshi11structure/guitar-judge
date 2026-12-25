// dsp.js: 音の解析と演奏判定。ブラウザと Node の両方で同じコードが動く。
// 方式: 譜面を正解として持ち、「鳴らした瞬間(オンセット)」ごとに
// 期待している音の倍音がスペクトルに立ち上がったかを確かめる。
(function (root) {
  'use strict';

  function createFFT(n) {
    const levels = Math.round(Math.log2(n));
    const cos = new Float64Array(n / 2);
    const sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      cos[i] = Math.cos((2 * Math.PI * i) / n);
      sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
      rev[i] = r;
    }
    return function fft(re, im) {
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          const tr = re[i]; re[i] = re[j]; re[j] = tr;
          const ti = im[i]; im[i] = im[j]; im[j] = ti;
        }
      }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1;
        const step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const tre = re[j + half] * cos[k] + im[j + half] * sin[k];
            const tim = -re[j + half] * sin[k] + im[j + half] * cos[k];
            re[j + half] = re[j] - tre; im[j + half] = im[j] - tim;
            re[j] += tre; im[j] += tim;
          }
        }
      }
    };
  }

  function hann(n) {
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    return w;
  }

  const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // 判定の調整値。test/judge.test.js でナイロンギターの音源に対して合わせた。
  const P = {
    tolCents: 40,        // 倍音の周波数が合っているとみなす幅
    relFloor: 0.04,      // フレーム内の最大ピークに対する下限
    maskRatio: 4,        // 近くにこの倍率以上強いピークがあれば、その裾とみなして無視する
    riseNew: 1.15,       // オンセット前後で基音の強さが何倍になれば「弾いた」とみなすか
    riseRepeat: 0.6,     // 直前と同じ音を弾き直す場面では、鳴っていれば可とする(弱く弾き直すこともある)
    decideAfter: 0.24,   // オンセットから何秒後のスペクトルで判定するか
    fluxAbs: 0.04,       // オンセット検出の下限(雑音に埋もれた成分を除いた後の値に対して)
    fluxRel: 2.5,        // 直近の中央値に対する倍率
    minGap: 0.07,        // オンセットの最小間隔(秒)
    epsRef: 0.0075,       // 弾き始めの検出で、直近の最大の音の何倍より小さい成分を丸めるか
    epsNoise: 4,         // 同じく、周囲の雑音の何倍より小さい成分を丸めるか
    refHalfLife: 8       // 直近の最大の音を忘れていく速さ(半分になるまでの秒)
  };

  // 連続した音声サンプルを受け取り、スペクトルのピークとオンセットを出す
  class StreamAnalyzer {
    constructor(sampleRate) {
      this.sr = sampleRate;
      this.N = sampleRate >= 32000 ? 8192 : 4096;
      this.hop = this.N / 8;
      this.M = this.hop * 2;
      this.buf = new Float32Array(this.N * 4);
      this.w = 0;            // buf 内の書き込み位置
      this.total = 0;        // これまでに受け取ったサンプル数
      this.sinceHop = 0;
      this.fftN = createFFT(this.N);
      this.fftM = createFFT(this.M);
      this.winN = hann(this.N);
      this.winM = hann(this.M);
      this.reN = new Float64Array(this.N); this.imN = new Float64Array(this.N);
      this.reM = new Float64Array(this.M); this.imM = new Float64Array(this.M);
      this.prevSm = null;
      this.noiseHist = []; this.noise = 0; this.ref = 0; this.eps = 0; this.hops = 0;
      this.flux = [];        // 直近の {t, v}
      this.frames = [];      // 直近の {t, peaks, max}
      this.onsets = [];      // 判定待ちのオンセット
      this.lastOnsetT = -1;
      this.level = 0;
      this.onOnset = null;   // (onset, test) => void
    }

    push(block) {
      for (let i = 0; i < block.length; i++) {
        if (this.w >= this.buf.length) {
          this.buf.copyWithin(0, this.buf.length - this.N, this.buf.length);
          this.w = this.N;
        }
        this.buf[this.w++] = block[i];
        this.total++;
        if (++this.sinceHop >= this.hop) {
          this.sinceHop = 0;
          if (this.total >= this.N) this._hop();
        }
      }
    }

    _hop() {
      const { N, M, sr } = this;
      const end = this.w;
      const t = this.total / sr;

      // 短い窓: オンセット検出用のスペクトルフラックス
      let rms = 0;
      for (let i = 0; i < M; i++) {
        const s = this.buf[end - M + i];
        rms += s * s;
        this.reM[i] = s * this.winM[i]; this.imM[i] = 0;
      }
      this.level = Math.sqrt(rms / M);
      this.fftM(this.reM, this.imM);
      const k0 = Math.max(1, Math.floor((70 * M) / sr));
      const k1 = Math.min(M / 2 - 1, Math.ceil((5000 * M) / sr));
      // 弾き始めの検出は、入力の大きさに左右されないようにする。
      // 小さい成分を丸める下限 eps を固定値にせず、直近の最大の音(ref)と周囲の雑音(noise)から決める。
      const nb = k1 - k0 + 1;
      const sm = new Float32Array(nb);
      let fmax = 0;
      for (let k = k0; k <= k1; k++) {
        const mag = (4 / M) * Math.hypot(this.reM[k], this.imM[k]);
        sm[k - k0] = mag; if (mag > fmax) fmax = mag;
      }
      const sortedMags = Float32Array.from(sm).sort();
      this.noiseHist.push(sortedMags[nb >> 1]);
      if (this.noiseHist.length > 128) this.noiseHist.shift();
      if (this.hops++ % 8 === 0) { const h = this.noiseHist.slice().sort((a, b) => a - b); this.noise = h[Math.floor(h.length * 0.1)]; }
      this.ref = Math.max(fmax, this.ref * Math.pow(0.5, this.hop / sr / P.refHalfLife));
      const eps = Math.max(P.epsRef * this.ref, P.epsNoise * this.noise, 1e-7);
      this.eps = eps;
      let fl = 0;
      // 雑音に埋もれている成分(eps 未満)は数えない。雑音のゆらぎを弾き始めと取り違えないため
      if (this.prevSm) for (let i = 0; i < nb; i++) { if (sm[i] <= eps) continue; const d = Math.log((sm[i] + eps) / (this.prevSm[i] + eps)); if (d > 0) fl += d; }
      fl /= nb;
      this.prevSm = sm;
      this.flux.push({ t: t - M / sr / 2, v: fl });
      if (this.flux.length > 40) this.flux.shift();
      this._detectOnset();

      // 長い窓: 音の高さを確かめるためのピーク
      for (let i = 0; i < N; i++) { this.reN[i] = this.buf[end - N + i] * this.winN[i]; this.imN[i] = 0; }
      this.fftN(this.reN, this.imN);
      const b0 = Math.max(2, Math.floor((60 * N) / sr));
      const b1 = Math.min(N / 2 - 2, Math.ceil((5200 * N) / sr));
      const mags = new Float32Array(b1 + 2);
      let max = 0;
      for (let k = b0 - 1; k <= b1 + 1; k++) {
        const m = (4 / N) * Math.hypot(this.reN[k], this.imN[k]);
        mags[k] = m; if (m > max) max = m;
      }
      const floor = Math.max(max * 0.012, 3e-5);
      const peaks = [];
      for (let k = b0; k <= b1; k++) {
        const b = mags[k];
        if (b > floor && b > mags[k - 1] && b >= mags[k + 1]) {
          const la = Math.log(mags[k - 1] + 1e-12), lb = Math.log(b), lc = Math.log(mags[k + 1] + 1e-12);
          const den = la - 2 * lb + lc;
          const d = den !== 0 ? (0.5 * (la - lc)) / den : 0;
          peaks.push({ f: ((k + d) * sr) / N, m: Math.exp(lb - 0.25 * (la - lc) * d) });
        }
      }
      this.frames.push({ t, peaks, max });
      if (this.frames.length > 60) this.frames.shift();
      this._decide();
    }

    _detectOnset() {
      const fx = this.flux;
      const n = fx.length;
      if (n < 5) return;
      const c = fx[n - 3];           // 2 ホップ分待って極大かどうかを見る
      if (c.v < fx[n - 4].v || c.v < fx[n - 2].v || c.v < fx[n - 1].v || c.v < fx[n - 5].v) return;
      const past = fx.slice(Math.max(0, n - 33), n - 4).map((x) => x.v).sort((a, b) => a - b);
      const med = past.length ? past[past.length >> 1] : 0;
      if (c.v < Math.max(P.fluxAbs, P.fluxRel * med)) return;
      if (c.t - this.lastOnsetT < P.minGap) return;
      this.lastOnsetT = c.t;
      this.onsets.push({ t: c.t, strength: c.v });
    }

    _decide() {
      const now = this.frames[this.frames.length - 1].t;
      while (this.onsets.length && now >= this.onsets[0].t + P.decideAfter) {
        const o = this.onsets.shift();
        if (this.onOnset) this.onOnset(o, (midi, opts) => this.testNote(o, midi, opts));
      }
    }

    // フレーム内で midi の音がどれだけ鳴っているか
    strength(frame, midi) {
      const f0 = midiToHz(midi);
      const binHz = this.sr / this.N;
      const amps = [0, 0, 0, 0, 0, 0];
      const find = (f, mask) => {
        const tol = Math.max(f * (Math.pow(2, P.tolCents / 1200) - 1), binHz * 0.35);
        let best = 0;
        for (const p of frame.peaks) {
          if (p.f < f - tol) continue;
          if (p.f > f + tol) break;
          if (p.m > best) best = p.m;
        }
        if (best > 0 && mask) {
          // 立ち上がり直後は強いピークの両脇に偽のピークが出るので、基音ではそれを除く
          const lo = f * 0.88, hi = f * 1.135;
          for (const p of frame.peaks) {
            if (p.f < lo) continue;
            if (p.f > hi) break;
            if (p.m > best * P.maskRatio && Math.abs(p.f - f) > tol) return 0;
          }
        }
        return best;
      };
      let n = 0, maxA = 0;
      for (let h = 1; h <= 6; h++) {
        const f = f0 * h;
        if (f > 5000) break;
        const a = find(f, h === 1);
        amps[h - 1] = a;
        if (a > 0 && h <= 5) n++;
        if (a > maxA) maxA = a;
      }
      const wts = [1, 1, 0.8, 0.6, 0.5, 0.4];
      let S = 0;
      for (let h = 0; h < 6; h++) S += wts[h] * amps[h];
      let present = maxA >= frame.max * P.relFloor;
      if (present) {
        if (f0 >= 200) {
          present = amps[0] > 0 && amps[0] >= 0.08 * maxA && (n >= 2 || f0 > 600);
        } else {
          // 低音: ボディの共鳴が 100Hz・200Hz 付近に出るので、倍音が 3 本以上そろうことを求める。
          // マイクが基音を拾えない場合は 2・3 倍音で代える。
          present = n >= 3 && (amps[0] > 0 || (amps[1] > 0 && amps[2] > 0));
        }
      }
      return { S, present, amps, maxA, a1: amps[0] };
    }

    _around(o) {
      let before = null;
      const after = [];
      for (const fr of this.frames) {
        if (fr.t <= o.t - 0.005) before = fr;
        else if (fr.t >= o.t + 0.17 && fr.t <= o.t + 0.3) after.push(fr);
      }
      return { before, after };
    }

    _rise(o, midi) {
      const { before, after } = this._around(o);
      const b = before ? this.strength(before, midi).amps : [0, 0, 0, 0, 0, 0];
      let best = null;
      for (const fr of after) {
        const r = this.strength(fr, midi);
        if (r.present && (!best || r.S > best.S)) best = r;
      }
      if (!best) return { present: false, strength: 0, ratio: 0 };
      // 立ち上がり: はっきり出ている倍音のうち、弾く前から最も大きく伸びたもの。
      // 基音が他の音の倍音と重なっていると基音では測れないので、4 倍音まで見る。
      let ratio = 0;
      for (let h = 0; h < 4; h++) {
        if (best.amps[h] >= 0.15 * best.maxA) ratio = Math.max(ratio, best.amps[h] / (b[h] + 1e-9));
      }
      return { present: true, strength: best.S, ratio, a1: best.a1 };
    }

    // midi の m 分の 1 の周波数の音(1 オクターブ下なら m=2)が、このオンセットで鳴らされたか。
    // 上の音と重ならない倍音だけを見て、2 本以上が立ち上がっていれば鳴らされたとみなす。
    _lowerPlucked(o, lower, m, refAmp) {
      const { before, after } = this._around(o);
      if (!after.length) return false;
      const b = before ? this.strength(before, lower).amps : [0, 0, 0, 0, 0, 0];
      const a = this.strength(after[after.length - 1], lower).amps;
      let risen = 0;
      for (let h = 1; h <= 5; h++) {
        if (h % m === 0) continue;
        if (a[h - 1] >= 0.1 * refAmp && a[h - 1] >= P.riseNew * b[h - 1]) risen++;
      }
      return risen >= 2;
    }

    // オンセット o で midi の音が新しく鳴らされたか。
    // opts.mates: 同時に弾くはずの音 / opts.repeat: 直前に同じ音を弾いている / opts.lowest: 楽器の最低音
    testNote(o, midi, opts) {
      const r = this._rise(o, midi);
      if (!r.present) return { hit: false, strength: 0, ratio: 0 };
      let hit = r.ratio >= (opts && opts.repeat ? P.riseRepeat : P.riseNew);
      if (hit) {
        // 1 オクターブ下・12 度下・2 オクターブ下の音を弾くと、その倍音でこの音も鳴って見える。
        // 下の音が今まさに鳴らされていて、同時に弾く予定でもないなら、この音は弾いていないとみなす。
        const lowest = (opts && opts.lowest) || 38;
        for (const [k, m] of [[12, 2], [19, 3], [24, 4]]) {
          const lower = midi - k;
          if (lower < lowest || (opts && opts.mates && opts.mates.has(lower))) continue;
          if (this._lowerPlucked(o, lower, m, r.a1 || r.strength)) { hit = false; break; }
        }
      }
      return { hit, strength: r.strength, ratio: r.ratio };
    }
  }

  // 時間が近い音を 1 つのまとまり(同時に弾く音)にする
  function groupEvents(notes, tol) {
    const sorted = notes.slice().sort((a, b) => a.t - b.t || a.midi - b.midi);
    const events = [];
    for (const n of sorted) {
      const last = events[events.length - 1];
      if (last && n.t - last.t <= (tol || 0.04)) last.notes.push(n);
      else events.push({ t: n.t, notes: [n] });
    }
    return events;
  }

  const matesOf = (ev) => new Set(ev.notes.map((n) => n.midi));

  // 直前のまとまりで同じ高さの音をすでに弾けているか(弾き直し)
  function isRepeat(events, results, i, midi) {
    if (i === 0) return false;
    return events[i - 1].notes.some((n) => n.midi === midi && (results.get(n.id) || {}).state === 'hit');
  }

  // テンポモード: 譜面の時刻どおりに弾けたかを判定する(カラオケ採点型)
  class TempoJudge {
    constructor(notes, opts) {
      this.events = groupEvents(notes);
      this.window = (opts && opts.window) || 0.2;   // 許容するズレ(秒・実時間)
      this.speed = (opts && opts.speed) || 1;
      this.results = new Map();                      // id -> {state, dt, strength}
      this.extra = [];
      this.onChange = null;
      this.cursor = 0;
    }
    // s: オンセットの譜面上の時刻
    onset(s, test) {
      const W = this.window * this.speed;
      const used = new Set();
      let any = false;
      for (let i = this.cursor; i < this.events.length; i++) {
        const ev = this.events[i];
        if (ev.t > s + W) break;
        if (ev.t < s - W) continue;
        const mates = matesOf(ev);
        for (const n of ev.notes) {
          if (this.results.has(n.id) || used.has(n.midi)) continue;
          const r = test(n.midi, { mates, repeat: isRepeat(this.events, this.results, i, n.midi) });
          if (r.hit) {
            used.add(n.midi); any = true;
            this.results.set(n.id, { state: 'hit', dt: (s - n.t) / this.speed, strength: r.strength });
          }
        }
      }
      if (!any) this.extra.push(s);
      if (this.onChange) this.onChange();
    }
    // s: 現在の譜面上の時刻。判定の締め切りを過ぎた音をミスにする
    tick(s) {
      const W = (this.window + P.decideAfter + 0.08) * this.speed;
      let changed = false;
      while (this.cursor < this.events.length && this.events[this.cursor].t < s - W) {
        for (const n of this.events[this.cursor].notes) {
          if (!this.results.has(n.id)) { this.results.set(n.id, { state: 'miss' }); changed = true; }
        }
        this.cursor++;
      }
      if (changed && this.onChange) this.onChange();
      return this.cursor >= this.events.length;
    }
    get done() { return this.cursor >= this.events.length; }
  }

  // 追従モード: テンポは問わず、譜面の順番どおりに弾けたかを判定する
  class FollowJudge {
    constructor(notes, opts) {
      this.events = groupEvents(notes);
      this.lookahead = opts && opts.lookahead != null ? opts.lookahead : 1;
      this.results = new Map();
      this.extra = [];
      this.idx = 0;
      this.times = [];       // 各まとまりを弾き終えた時刻
      this.onChange = null;
    }
    // 1 回のオンセットで進めるのは 1 つのまとまりまで。
    // 先のまとまりは、その音が今すべて鳴ったときだけ「飛ばして先を弾いた」とみなす
    // (倍音の偶然の一致で先の音を拾わないため)。
    onset(tReal, test) {
      if (this.done) return;
      const used = new Set();
      let any = false;
      const isHit = (n) => (this.results.get(n.id) || {}).state === 'hit';
      const cur = this.events[this.idx];
      const mates = matesOf(cur);
      for (const n of cur.notes) {
        if (isHit(n)) continue;
        const r = test(n.midi, { mates, repeat: isRepeat(this.events, this.results, this.idx, n.midi) });
        if (r.hit) {
          used.add(n.midi); any = true;
          this.results.set(n.id, { state: 'hit', strength: r.strength });
        }
      }
      if (cur.notes.every(isHit)) {
        this.times[this.idx] = tReal;
        this.idx++;
      } else {
        for (let k = 1; k <= this.lookahead && this.idx + k < this.events.length; k++) {
          const ev = this.events[this.idx + k];
          const m2 = matesOf(ev);
          const got = [];
          for (const n of ev.notes) {
            if (used.has(n.midi)) break;
            const r = test(n.midi, { mates: m2, repeat: false });
            if (!r.hit) break;
            got.push([n, r]);
          }
          if (got.length === ev.notes.length) {
            for (let j = this.idx; j < this.idx + k; j++) this._close(j);
            for (const [n, r] of got) this.results.set(n.id, { state: 'hit', strength: r.strength });
            this.times[this.idx + k] = tReal;
            this.idx += k + 1;
            any = true;
            break;
          }
        }
      }
      if (!any) this.extra.push(tReal);
      if (this.onChange) this.onChange();
    }
    _close(j) {
      for (const n of this.events[j].notes) {
        if (!this.results.has(n.id)) this.results.set(n.id, { state: 'miss' });
      }
    }
    // 今のまとまりをあきらめて次へ進む
    skip() {
      if (this.idx < this.events.length) { this._close(this.idx); this.idx++; if (this.onChange) this.onChange(); }
    }
    finish() {
      for (let j = this.idx; j < this.events.length; j++) this._close(j);
      this.idx = this.events.length;
      if (this.onChange) this.onChange();
    }
    get done() { return this.idx >= this.events.length; }
    get position() { return this.idx < this.events.length ? this.events[this.idx].t : null; }
  }

  // 結果の集計
  function summarize(notes, results, extra) {
    let hit = 0, miss = 0, pending = 0;
    const strengths = [], dts = [];
    for (const n of notes) {
      const r = results.get(n.id);
      if (!r) pending++;
      else if (r.state === 'hit') { hit++; strengths.push(r.strength); if (r.dt != null) dts.push(r.dt); }
      else miss++;
    }
    const sorted = strengths.slice().sort((a, b) => a - b);
    const median = sorted.length ? sorted[sorted.length >> 1] : 0;
    let weak = 0;
    for (const n of notes) {
      const r = results.get(n.id);
      if (r && r.state === 'hit') { r.weak = r.strength < median * 0.3; if (r.weak) weak++; }
    }
    const judged = hit + miss;
    const mean = dts.length ? dts.reduce((a, b) => a + b, 0) / dts.length : null;
    const spread = dts.length ? Math.sqrt(dts.reduce((a, b) => a + (b - mean) * (b - mean), 0) / dts.length) : null;
    return { hit, miss, pending, weak, judged, extra: extra.length, accuracy: judged ? hit / judged : null, meanDt: mean, spreadDt: spread };
  }

  // 譜面なしで「いま鳴った音の高さ」を推定する(検証ページ用)。frames は弾いた直後のフレームの配列。
  // 倍音がいちばん多くそろう基音を選ぶ。1 オクターブ下も同じだけそろうので、同点なら高い方を採る。
  function guessPitch(frames) {
    let best = null;
    for (const fr of frames) {
      if (!fr.peaks.length) continue;
      const max = fr.max || 1e-12;
      const strong = fr.peaks.filter((p) => p.m >= 0.03 * max && p.f <= 3000);
      const top = strong.slice().sort((x, y) => y.m - x.m).slice(0, 8);
      const cands = [];
      for (const p of top) for (let k = 1; k <= 8; k++) { const f = p.f / k; if (f >= 65 && f <= 1400) cands.push(f); }
      let frameBest = null, frameMax = 0; const scored = [];
      for (const f0 of cands) {
        let S = 0, n = 0;
        for (let h = 1; h * f0 <= 3000 && h <= 24; h++) {
          const f = h * f0, tol = f * 0.02; let a = 0;
          for (const p of strong) { if (p.f < f - tol) continue; if (p.f > f + tol) break; if (p.m > a) a = p.m; }
          if (a > 0) { S += Math.sqrt(a / max); n++; }
        }
        scored.push({ f0, S, n }); if (S > frameMax) frameMax = S;
      }
      for (const c of scored) if (c.S >= 0.85 * frameMax && c.n >= 2 && (!frameBest || c.f0 > frameBest.f0)) frameBest = c;
      if (frameBest && (!best || frameBest.S > best.S)) best = frameBest;
    }
    if (!best) return null;
    const midi = 69 + 12 * Math.log2(best.f0 / 440), near = Math.round(midi);
    return { hz: best.f0, midi: near, cents: Math.round((midi - near) * 100), harmonics: best.n };
  }

  const api = { createFFT, StreamAnalyzer, TempoJudge, FollowJudge, groupEvents, summarize, midiToHz, guessPitch, P };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GT_DSP = api;
})(typeof self !== 'undefined' ? self : this);
