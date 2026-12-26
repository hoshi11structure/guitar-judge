// 同時に鳴る音も読める方式の候補: Basic Pitch(Spotify、Apache-2.0)を、同じ「本物のギターの録音から組んだ場面」で確かめる
const fs = require('fs'), path = require('path'); const tf = require('@tensorflow/tfjs'); const T = require('../../app/transcribe.js');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
function readWav(file) { const b = fs.readFileSync(file); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4); const d = b.subarray(o + 8, o + 8 + b.readUInt32LE(o + 4)); const x = new Float32Array(d.length / 2); for (let i = 0; i < x.length; i++) x[i] = d.readInt16LE(i * 2) / 32768; return { sr: b.readUInt32LE(24), x }; }
async function loadModel() { const dir = path.join(__dirname, '../../app/model'); const json = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'))); const bin = fs.readFileSync(path.join(dir, 'group1-shard1of1.bin')); return tf.loadGraphModel(tf.io.fromMemory({ modelTopology: json.modelTopology, weightSpecs: json.weightsManifest[0].weights, weightData: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength), format: json.format })); }
(async () => {
  const model = await loadModel(); const tot = { played: 0, right: 0, missed: 0, extra: 0 }; const errs = []; let secs = 0, audio = 0;
  const names = fs.readdirSync(__dirname + '/out22').map((f) => f.replace('.wav', '')).filter((n) => !process.argv[2] || n.startsWith(process.argv[2]));
  for (const name of names) {
    const { sr, x } = readWav(`${__dirname}/out22/${name}.wav`); const t0 = Date.now(); const notes = T.toNotes(await T.run(tf, model, x), {}); secs += (Date.now() - t0) / 1000; audio += x.length / sr;
    const sc = S[name] || { notes: [], about: '何も弾いていない音源' }; const used = new Set(); let right = 0; const miss = [];
    for (const w of sc.notes) { const want = Math.round(69 + 12 * Math.log2(w.hz / 440)); const j = notes.findIndex((n, k) => !used.has(k) && n.midi === want && Math.abs(n.t - w.t) < 0.12); if (j >= 0) { used.add(j); right++; errs.push(notes[j].t - w.t); } else miss.push(want); }
    const extra = notes.filter((n, k) => !used.has(k));
    if (!name.startsWith('one_')) { tot.played += sc.notes.length; tot.right += right; tot.missed += miss.length; tot.extra += extra.length; }
    console.log(`${right === sc.notes.length && !extra.length ? '○' : '×'} ${name}(${sc.about}): 弾いた ${sc.notes.length} / 正しく出た ${right} / 出なかった ${miss.length}${miss.length ? ' [' + miss.join(',') + ']' : ''} / 余分 ${extra.length}${extra.length ? ' [' + extra.slice(0, 8).map((n) => `${n.midi}@${n.t.toFixed(2)}`).join(' ') + ']' : ''}`);
  }
  errs.sort((a, b) => a - b);
  console.log(`まとめ(1音だけの場面を除く): 弾いた ${tot.played} / 正しく出た ${tot.right} / 出なかった ${tot.missed} / 余分 ${tot.extra} | 時刻のずれ 中央 ${Math.round(errs[errs.length >> 1] * 1000)}ms | 計算時間 ${secs.toFixed(0)}秒(音源 ${audio.toFixed(0)}秒ぶん、この環境のCPU)`);
})();
