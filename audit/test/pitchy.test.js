// pitchy(McLeod方式)を、参照したチューナー(@chordbook/tuner)と同じ設定で回す。
// 設定: はっきり度 0.9 超だけ採用 / バッファ約0.19秒 / 50ミリ秒ごと。こちらで足したのは周波数の範囲(60〜1400Hz)だけ。
const fs = require('fs'); const vm = require('vm');
const ctx = {}; vm.runInNewContext(fs.readFileSync('/home/claude/guitar-judge/vendor/pitchy.js', 'utf8') + '\nthis.Pitchy = Pitchy;', ctx);
const { PitchDetector } = ctx.Pitchy;
const scen = JSON.parse(fs.readFileSync(__dirname + '/out/real_scen.json'));
const CL = parseFloat(process.env.CL || '0.9');
function load(name) { const b = fs.readFileSync(`${__dirname}/out/${name}.wav`); const sr = b.readUInt32LE(24); const d = b.subarray(44); const x = new Float32Array(d.length / 2); for (let i = 0; i < x.length; i++) x[i] = d.readInt16LE(i * 2) / 32768; return { sr, x }; }
function readings(x, sr) {
  const N = sr >= 32000 ? 8192 : 4096; const det = PitchDetector.forFloat32Array(N); const step = Math.round(sr * 0.05); const out = [];
  for (let i = 0; i + N <= x.length; i += step) { const [f, c] = det.findPitch(x.subarray(i, i + N), sr); out.push({ t: (i + N) / sr, f, c, ok: c > CL && f > 60 && f < 1400 }); }
  return out;
}
const cents = (f, g) => 1200 * Math.log2(f / g);
for (const name of process.argv.slice(2)) {
  const { sr, x } = load(name); const sc = scen[name]; const rd = readings(x, sr);
  const ok = rd.filter((r) => r.ok); const rows = [];
  let stray = 0, wrong = 0;
  for (const r of ok) {
    // その時刻までに弾かれた弦のどれかの高さ(±30セント)なら「鳴っている音を正しく読んだ」
    const sounding = sc.plucks.filter((p) => p.t < r.t - 0.02);
    if (!sounding.length) { stray++; continue; }
    if (!sounding.some((p) => Math.abs(cents(r.f, p.hz)) < 30)) wrong++;
  }
  for (const [i, p] of sc.plucks.entries()) {
    const next = sc.plucks[i + 1] ? sc.plucks[i + 1].t : sc.total;
    const w = ok.filter((r) => r.t > p.t + 0.19 && r.t < Math.min(next, p.t + 1.5));
    const mine = w.filter((r) => Math.abs(cents(r.f, p.hz)) < 30);
    const first = ok.find((r) => r.t > p.t && Math.abs(cents(r.f, p.hz)) < 30);
    rows.push(`${p.hz.toFixed(1)}Hz→${mine.length ? mine.map((r) => r.f).sort((a, b) => a - b)[mine.length >> 1].toFixed(1) : '読めず'}(${mine.length}/${w.length}回${first ? '、' + Math.round((first.t - p.t) * 1000) + 'ms後' : ''})`);
  }
  console.log(`${name}: 採用した読み ${ok.length}/${rd.length} | 何も弾いていない時の読み ${stray} | 鳴っていない高さの読み ${wrong}\n   ${rows.join(' ')}`);
}
if (process.env.SHOW) { const name = process.env.SHOW; const { sr, x } = load(name); const sc = scen[name]; const rd = readings(x, sr); console.log(rd.filter((r) => r.ok && !sc.plucks.filter((p) => p.t < r.t - 0.02).some((p) => Math.abs(cents(r.f, p.hz)) < 30)).map((r) => `${r.t.toFixed(2)}s ${r.f.toFixed(1)}Hz(${r.c.toFixed(2)})`).join(' ')); }
