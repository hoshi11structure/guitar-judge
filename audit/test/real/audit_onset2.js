const { frames } = require('./chain.js'); const fs = require('fs');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
function series(file) { const { frames: fr } = frames(file); const o = { hf: [], lv: [], sub: [], t: [] }; for (const f of fr) for (let k = 0; k < 5; k++) { o.hf.push(f.hf[k]); o.lv.push(f.lv[k]); o.sub.push(f.sub[k]); o.t.push(f.t - (5 - k) * f.dt); } return o; }
// 跳ね上がり = 今の値 − 直前0.1秒(直近0.02秒を除く)の基準。基準は中央値か最大値
const rise = (v, base) => { const r = new Array(v.length).fill(0); for (let i = 12; i < v.length; i++) { const w = v.slice(i - 12, i - 2); r[i] = v[i] - (base === 'max' ? Math.max(...w) : med(w)); } return r; };
const measures = { '高い成分(中央値基準)': (s) => rise(s.hf, 'med'), '全体の大きさ(中央値基準)': (s) => rise(s.lv, 'med'), '全体の大きさ(最大値基準)': (s) => rise(s.lv, 'max'), '60〜1400Hzの大きさ(最大値基準)': (s) => rise(s.sub, 'max'), '高い成分(最大値基準)': (s) => rise(s.hf, 'max') };
const names = Object.keys(S).filter((n) => !n.startsWith('one_') && n !== 'two_notes');
const cache = {}; for (const n of names) cache[n] = series(`${__dirname}/out/${n}.wav`);
const st = ['rs_steps', 'rs_room_only', 'rs_tail_flicker'].map((n) => series(`/home/claude/gt/test/out/${n}.wav`));
for (const [label, fn] of Object.entries(measures)) {
  const pl = [], other = [], steps = [];
  for (const n of names) { const s = cache[n], r = fn(s); const times = [...new Set(S[n].notes.map((x) => x.t))];
    for (const T of times) { let m = -99; for (let i = 0; i < s.t.length; i++) if (s.t[i] > T - 0.015 && s.t[i] < T + 0.06 && r[i] > m) m = r[i]; pl.push(m); }
    // 弾いていない時: 0.05秒のかたまりごとに最大を取る(同じ出来事を何度も数えない)
    for (let i = 0; i < s.t.length; i += 5) { if (times.some((T) => s.t[i] > T - 0.08 && s.t[i] < T + 0.15)) continue; other.push(Math.max(...r.slice(i, i + 5))); } }
  for (const s of st) { const r = fn(s); for (let i = 0; i < r.length; i += 5) steps.push(Math.max(...r.slice(i, i + 5))); }
  console.log(label + ': ' + [3, 4, 6, 8].map((th) => `${th}dB→取りこぼし${pl.filter((m) => m < th).length}/${pl.length}・弾いていない時${other.filter((v) => v >= th).length}・物音の音源${steps.filter((v) => v >= th).length}`).join(' | '));
}
