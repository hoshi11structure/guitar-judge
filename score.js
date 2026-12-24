// score.js: 音符の整理、テンポの推定、拍への割り付け、TAB(弦とフレット)の割り当て
(function (root) {
  'use strict';

  const TUNINGS = {
    standard: { name: '標準 (EADGBE)', open: [64, 59, 55, 50, 45, 40] },   // 1弦→6弦
    dropD: { name: 'ドロップD (DADGBE)', open: [64, 59, 55, 50, 45, 38] }
  };
  const MAX_FRET = 19;
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = (m) => NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);

  // 採譜結果の掃除: 倍音を別の音として拾ったものと、ほぼ同時の重複を除く
  function cleanNotes(notes) {
    const sorted = notes.slice().sort((a, b) => a.t - b.t || a.midi - b.midi);
    const out = [];
    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      let drop = false;
      for (let j = i - 1; j >= 0 && n.t - sorted[j].t < 0.06 && !drop; j--) {
        if (sorted[j].midi === n.midi && !sorted[j]._drop) drop = true;
      }
      // 同時に鳴らした低い音の 2・3・4・5 倍音にあたり、それより弱く、ごく短い音は倍音とみなす
      for (let j = 0; j < sorted.length && !drop; j++) {
        const m = sorted[j];
        if (m === n || Math.abs(m.t - n.t) > 0.05) continue;
        const k = n.midi - m.midi;
        if ((k === 12 || k === 19 || k === 24 || k === 28) && n.amp < 0.7 * m.amp && n.d < 0.18 * m.d) drop = true;
      }
      n._drop = drop;
      if (!drop) out.push(n);
    }
    for (const n of sorted) delete n._drop;
    return out;
  }

  // テンポの推定: 音の始まりが 16 分の格子にどれだけ乗るかを円周平均で測る
  function estimateTempo(notes) {
    const ts = [];
    const sorted = notes.slice().sort((a, b) => a.t - b.t);
    for (const n of sorted) if (!ts.length || n.t - ts[ts.length - 1] > 0.04) ts.push(n.t);
    if (ts.length < 4) return { bpm: 80, offset: ts.length ? ts[0] : 0, confidence: 0 };
    const conc = (period) => {
      let re = 0, im = 0;
      for (const t of ts) { const a = (2 * Math.PI * t) / period; re += Math.cos(a); im += Math.sin(a); }
      return { r: Math.hypot(re, im) / ts.length, phase: Math.atan2(im, re) };
    };
    let best = null;
    for (let bpm = 50; bpm <= 132; bpm += 0.25) {
      const beat = 60 / bpm;
      const s = conc(beat / 4).r + 0.6 * conc(beat / 2).r + 0.6 * conc(beat).r;
      if (!best || s > best.s) best = { bpm, s };
    }
    const beat = 60 / best.bpm;
    const c = conc(beat);
    let offset = (c.phase / (2 * Math.PI)) * beat;          // 拍の位置(周期 beat)
    // 最初の音に最も近い拍を 1 拍目にする
    const k = Math.round((ts[0] - offset) / beat);
    offset += k * beat;
    return { bpm: Math.round(best.bpm * 2) / 2, offset, confidence: best.s / 2.2 };
  }

  // 16 分の格子に割り付ける。slot は曲頭(1 小節目の 1 拍目)からの 16 分の数
  function quantize(notes, bpm, offset) {
    const g = 60 / bpm / 4;
    let min = Infinity;
    for (const n of notes) { n.slot = Math.round((n.t - offset) / g); if (n.slot < min) min = n.slot; }
    if (min < 0) { const shift = Math.ceil(-min / 4) * 4; for (const n of notes) n.slot += shift; }
    for (const n of notes) n.qlen = Math.max(1, Math.round(n.d / g));
    return notes;
  }

  // 弦とフレットの割り当て。同時に弾く音ごとに、手の位置の移動と指の開きが小さい押さえ方を選ぶ
  function assignTab(notes, opts) {
    const tuning = TUNINGS[(opts && opts.tuning) || 'standard'] || TUNINGS.standard;
    const capo = (opts && opts.capo) || 0;
    const open = tuning.open.map((m) => m + capo);
    const sorted = notes.slice().sort((a, b) => a.t - b.t || b.midi - a.midi);
    const groups = [];
    for (const n of sorted) {
      const last = groups[groups.length - 1];
      if (last && n.t - last.t <= 0.04) last.notes.push(n); else groups.push({ t: n.t, notes: [n] });
    }
    let pos = 0;                                              // 今の手の位置(フレット)
    for (const g of groups) {
      const ns = g.notes.slice(0, 6);
      let best = null;
      const search = (i, usedStrings, acc) => {
        if (i === ns.length) {
          const fretted = acc.filter((a) => a.fret > 0).map((a) => a.fret);
          const lo = fretted.length ? Math.min(...fretted) : pos;
          const hi = fretted.length ? Math.max(...fretted) : pos;
          let cost = (hi - lo > 4 ? 50 + 10 * (hi - lo) : 2 * (hi - lo));
          for (const a of acc) cost += a.fret === 0 ? 0 : 0.5 * Math.abs(a.fret - Math.max(1, pos)) + 0.6 * a.fret;
          // 高い音ほど細い弦になる並びを優先する
          for (let x = 1; x < acc.length; x++) if (acc[x].string < acc[x - 1].string) cost += 6;
          if (!best || cost < best.cost) best = { cost, acc: acc.slice(), lo, fretted: fretted.length };
          return;
        }
        let any = false;
        for (let s = 0; s < 6; s++) {
          if (usedStrings & (1 << s)) continue;
          const fret = ns[i].midi - open[s];
          if (fret < 0 || fret > MAX_FRET - capo) continue;
          any = true;
          acc.push({ string: s + 1, fret });
          search(i + 1, usedStrings | (1 << s), acc);
          acc.pop();
        }
        if (!any) { acc.push({ string: 0, fret: 0 }); search(i + 1, usedStrings, acc); acc.pop(); }
      };
      search(0, 0, []);
      ns.forEach((n, i) => { n.string = best.acc[i].string; n.fret = best.acc[i].fret; });
      for (const n of g.notes.slice(6)) { n.string = 0; n.fret = 0; }
      if (best.fretted) pos = best.lo;
    }
    return notes;
  }

  function prepare(notes, settings) {
    notes.sort((a, b) => a.t - b.t || a.midi - b.midi);
    notes.forEach((n, i) => { n.id = i; });
    quantize(notes, settings.bpm, settings.offset);
    // 出典の譜面から読んだ弦・フレットは、そのまま使う(こちらで割り当て直さない)
    if (!settings.keepTab) assignTab(notes, settings);
    return notes;
  }

  // TABの読み取り結果(ページごとの {capo, tuning, bpm, events})から音符の並びを作る。
  // events: [{notes:[{s:弦1〜6, f:フレット, u:自信なし}], beats:4分音符いくつ分か}]
  function fromTab(pages, opts) {
    const first = pages.find((p) => p && p.events && p.events.length) || {};
    const tuning = first.tuning === 'dropD' ? 'dropD' : 'standard';
    const capo = Number.isInteger(first.capo) && first.capo > 0 && first.capo <= 12 ? first.capo : 0;
    const bpm = (opts && opts.bpm) || (first.bpm >= 30 && first.bpm <= 240 ? Math.round(first.bpm) : 60);
    const open = TUNINGS[tuning].open;
    const beat = 60 / bpm;
    let t = (opts && opts.startAt) || 0;
    const notes = [];
    let events = 0, unsure = 0;
    for (const page of pages) {
      for (const ev of (page && Array.isArray(page.events) ? page.events : [])) {
        const beats = typeof ev.beats === 'number' && ev.beats > 0 && ev.beats <= 8 ? ev.beats : 1;
        const dur = beats * beat;
        const seen = new Set();
        const valid = (Array.isArray(ev.notes) ? ev.notes : []).filter((n) => {
          const ok = n && Number.isInteger(n.s) && n.s >= 1 && n.s <= 6 && Number.isInteger(n.f) && n.f >= 0 && n.f <= 24 && !seen.has(n.s);
          if (ok) seen.add(n.s);
          return ok;
        });
        for (const n of valid) {
          notes.push({ t, d: Math.max(dur, 0.25), midi: open[n.s - 1] + capo + n.f, string: n.s, fret: n.f, amp: 0.8, unsure: !!n.u });
          if (n.u) unsure++;
        }
        if (valid.length) events++;
        t += dur;
      }
    }
    return { notes, events, unsure, end: t, settings: { bpm, offset: (opts && opts.offset) || 0, beats: 4, tuning, capo, keepTab: true } };
  }

  // 最初から入っているサンプル曲(ベートーヴェン「歓喜の歌」冒頭。メロディと低音)
  function sampleScore() {
    const piece = [[0, 4, 64], [4, 4, 64], [8, 4, 65], [12, 4, 67], [0, 8, 48], [8, 8, 48],
      [16, 4, 67], [20, 4, 65], [24, 4, 64], [28, 4, 62], [16, 8, 43], [24, 8, 43],
      [32, 4, 60], [36, 4, 60], [40, 4, 62], [44, 4, 64], [32, 8, 48], [40, 8, 48],
      [48, 6, 64], [54, 2, 62], [56, 8, 62], [48, 8, 43], [56, 8, 43]];
    const bpm = 80, g = 60 / bpm / 4;
    const settings = { bpm, offset: 0, beats: 4, tuning: 'standard', capo: 0 };
    const notes = piece.map(([s, l, m]) => ({ t: s * g, d: l * g, midi: m, amp: 0.8 }));
    return { title: 'サンプル: 歓喜の歌(冒頭)', source: { kind: 'sample' }, settings, notes: prepare(notes, settings) };
  }

  const api = { TUNINGS, MAX_FRET, noteName, cleanNotes, estimateTempo, quantize, assignTab, prepare, fromTab, sampleScore };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GT_SCORE = api;
})(typeof self !== 'undefined' ? self : this);
