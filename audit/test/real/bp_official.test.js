// Basic Pitch の公式パッケージ(@spotify/basic-pitch 1.0.1)をそのまま使って、本物のギターの録音から組んだ場面を確かめる。
// 後処理の設定は2通り: 関数の既定値(0.5 / 0.3 / 5)と、公式READMEの例の値(0.25 / 0.25 / 5)
const fs = require('fs'), path = require('path'); const tf = require('@tensorflow/tfjs');
const { BasicPitch, outputToNotesPoly, addPitchBendsToNoteEvents, noteFramesToTime } = require('@spotify/basic-pitch');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
function readWav(file) { const b = fs.readFileSync(file); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4); const d = b.subarray(o + 8, o + 8 + b.readUInt32LE(o + 4)); const x = new Float32Array(d.length / 2); for (let i = 0; i < x.length; i++) x[i] = d.readInt16LE(i * 2) / 32768; return x; }
const dir = path.join(__dirname, '../../node_modules/@spotify/basic-pitch/model'); const json = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'))); const bin = fs.readFileSync(path.join(dir, 'group1-shard1of1.bin'));
const model = tf.loadGraphModel(tf.io.fromMemory({ modelTopology: json.modelTopology, weightSpecs: json.weightsManifest[0].weights, weightData: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength), format: json.format }));
(async () => {
  const bp = new BasicPitch(model); const cfgs = { '既定値(0.5/0.3)': [0.5, 0.3, 5], 'READMEの例(0.25/0.25)': [0.25, 0.25, 5] };
  const tot = {}; for (const k of Object.keys(cfgs)) tot[k] = { played: 0, right: 0, extra: 0, oct: 0, ghost: 0, lines: [] };
  const names = fs.readdirSync(__dirname + '/out22').map((f) => f.replace('.wav', '')).filter((n) => !n.startsWith('one_'));
  let secs = 0, audio = 0;
  for (const name of names) {
    const x = readWav(`${__dirname}/out22/${name}.wav`); const frames = [], onsets = [], contours = []; const t0 = Date.now();
    await bp.evaluateModel(x, (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); }, () => {});
    secs += (Date.now() - t0) / 1000; audio += x.length / 22050;
    for (const [k, [a, b, c]] of Object.entries(cfgs)) {
      const notes = noteFramesToTime(addPitchBendsToNoteEvents(contours, outputToNotesPoly(frames.map((r) => Float32Array.from(r)), onsets.map((r) => Float32Array.from(r)), a, b, c))).map((n) => ({ t: n.startTimeSeconds, midi: n.pitchMidi }));
      const sc = S[name] || { notes: [] }; const used = new Set(); let right = 0; const miss = [];
      for (const w of sc.notes) { const want = Math.round(69 + 12 * Math.log2(w.hz / 440)); const j = notes.findIndex((n, i) => !used.has(i) && n.midi === want && Math.abs(n.t - w.t) < 0.12); if (j >= 0) { used.add(j); right++; } else miss.push(want); }
      const extra = notes.filter((n, i) => !used.has(i)); const oct = extra.filter((n) => sc.notes.some((w) => Math.abs(n.t - w.t) < 0.12 && [12, 19, 24].includes(n.midi - Math.round(69 + 12 * Math.log2(w.hz / 440))))).length;
      const T = tot[k]; if (sc.notes.length) { T.played += sc.notes.length; T.right += right; T.extra += extra.length; T.oct += oct; } else T.ghost += extra.length;
      T.lines.push(`${name}: ${right}/${sc.notes.length}${miss.length ? ' 出なかった[' + miss + ']' : ''} 余分${extra.length}(うち倍音の高さ${oct})`);
    }
  }
  for (const [k, T] of Object.entries(tot)) { console.log(`== ${k}: 弾いた ${T.played} / 正しく出た ${T.right} / 余分 ${T.extra}(うち、弾いた音の1オクターブ上・12度上・2オクターブ上: ${T.oct}) / 何も弾いていない音源での音 ${T.ghost}`); console.log('   ' + T.lines.join(' | ')); }
  console.log(`計算時間 ${secs.toFixed(0)}秒 / 音源 ${audio.toFixed(0)}秒ぶん(この環境、画像処理装置なしのJavaScript計算)`);
})();
