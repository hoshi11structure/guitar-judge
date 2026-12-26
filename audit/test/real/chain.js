// ブラウザの検証ページと同じ流れを手元で再現する: 低域・高域を切る → 50ミリ秒ごとに直近の波形を取り出す → pitchy で読む
const fs = require('fs'), vm = require('vm');
const ctx = {}; vm.runInNewContext(fs.readFileSync('/home/claude/guitar-judge/vendor/pitchy.js', 'utf8') + '\nthis.Pitchy = Pitchy;', ctx);
const { PitchDetector } = ctx.Pitchy;
function loadWav(file) { const b = fs.readFileSync(file); const sr = b.readUInt32LE(24); const d = b.subarray(44); const x = new Float32Array(d.length / 2); for (let i = 0; i < x.length; i++) x[i] = d.readInt16LE(i * 2) / 32768; return { sr, x }; }
// Web Audio の BiquadFilterNode と同じ係数(lowpass / highpass、Q は既定の 1dB)
function biquad(x, sr, type, f0) {
  const w0 = 2 * Math.PI * f0 / sr, c = Math.cos(w0), alpha = Math.sin(w0) / (2 * Math.pow(10, 1 / 20));
  const b1 = type === 'lowpass' ? 1 - c : -(1 + c), b0 = type === 'lowpass' ? (1 - c) / 2 : (1 + c) / 2, a0 = 1 + alpha, a1 = -2 * c, a2 = 1 - alpha;
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = (b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}
const dB = (z) => (z > 1e-7 ? 20 * Math.log10(z) : -140);
// 50ミリ秒ごとのフレーム: { t, hz, clarity, sub: 直近50ミリ秒を10ミリ秒ずつに分けた大きさ(dB)×5, peak }
function frames(file, opt = {}) {
  const { sr, x } = loadWav(file);
  const y = biquad(biquad(x, sr, 'lowpass', opt.maxHz || 1400), sr, 'highpass', opt.minHz || 60);
  // 約0.1秒ぶんの波形で読む(44.1kHz で 0.093秒、16kHz で 0.128秒)
  const N = opt.buffer || (sr >= 32000 ? 4096 : 2048), det = PitchDetector.forFloat32Array(N), step = Math.round(sr * (opt.hop || 0.05)), sub = Math.round(sr * 0.01), nsub = Math.round(step / sub), out = [];
  for (let end = N; end <= y.length; end += step) {
    const [hz, clarity] = det.findPitch(y.subarray(end - N, end), sr);
    const s = []; let peak = 0;
    for (let k = nsub; k >= 1; k--) { let q = 0; const a = end - k * sub; for (let i = a; i < a + sub; i++) q += y[i] * y[i]; s.push(dB(Math.sqrt(q / sub))); }
    for (let i = end - step; i < end; i++) { const v = Math.abs(x[i]); if (v > peak) peak = v; }
    // 10ミリ秒ごとの、元の音の大きさ(lv)と、高い成分に重みを付けた大きさ(hf: 隣り合う値の差のエネルギー)。弾いた瞬間は hf が跳ね上がる
    const lv = [], hf = [];
    for (let k = nsub; k >= 1; k--) { let q = 0, h = 0; const a = end - k * sub; for (let i = a; i < a + sub; i++) { q += x[i] * x[i]; const d = x[i] - x[i - 1]; h += d * d; } lv.push(dB(Math.sqrt(q / sub))); hf.push(dB(Math.sqrt(h / sub))); }
    out.push({ t: end / sr, hz, clarity, sub: s, peak, lv, hf, dt: sub / sr });
  }
  return { sr, N, frames: out };
}
module.exports = { loadWav, biquad, frames, dB, PitchDetector };
