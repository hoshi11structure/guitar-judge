// 弾いた瞬間と、それ以外の時とで、「高い成分の跳ね上がり」がどれだけ違うか
const { frames } = require('./chain.js'); const fs = require('fs');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const q = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor((a.length - 1) * p)];
const pl = [], other = [];
function series(file) { const { frames: fr } = frames(file); const hf = [], t = []; for (const f of fr) for (let k = 0; k < 5; k++) { hf.push(f.hf[k]); t.push(f.t - (5 - k) * f.dt); } return { hf, t }; }
function rises(hf) { const r = new Array(hf.length).fill(0); for (let i = 12; i < hf.length; i++) r[i] = hf[i] - med(hf.slice(i - 12, i - 2)); return r; }
for (const name of Object.keys(S).filter((n) => !n.startsWith('one_') && n !== 'two_notes')) {
  const sc = S[name]; const { hf, t } = series(`${__dirname}/out/${name}.wav`); const r = rises(hf);
  const times = [...new Set(sc.notes.map((n) => n.t))];
  for (const T of times) { let m = -99; for (let i = 0; i < t.length; i++) if (t[i] > T - 0.015 && t[i] < T + 0.05 && r[i] > m) m = r[i]; pl.push({ m, name, T }); }
  for (let i = 0; i < t.length; i++) if (!times.some((T) => t[i] > T - 0.03 && t[i] < T + 0.12)) other.push(r[i]);
}
const steps = []; for (const n of ['rs_steps', 'rs_room_only', 'rs_tail_flicker']) { const { hf } = series(`/home/claude/gt/test/out/${n}.wav`); steps.push(...rises(hf)); }
const pm = pl.map((p) => p.m);
console.log(`弾いた瞬間(${pm.length}回)の跳ね上がり(dB): 最小 ${q(pm, 0).toFixed(1)} / 5% ${q(pm, 0.05).toFixed(1)} / 中央 ${med(pm).toFixed(1)}`);
console.log('  小さい順:', pl.sort((a, b) => a.m - b.m).slice(0, 8).map((p) => `${p.m.toFixed(1)}(${p.name} ${p.T.toFixed(1)}s)`).join(' '));
for (const th of [6, 8, 10, 12, 15]) console.log(`  しきい値 ${th}dB: 弾いた音の取りこぼし ${pm.filter((m) => m < th).length}/${pm.length} | 弾いていない時に超えた回数 ${other.filter((v) => v >= th).length}/${other.length}区間 | 歩く音・部屋の音・余韻だけの音源で超えた回数 ${steps.filter((v) => v >= th).length}/${steps.length}区間`);
