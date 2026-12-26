// モデルの出力(フレームごとの音の強さ・弾き始めの強さ)を場面ごとに保存する。後処理の設定を変えて比べる時に、モデルを回し直さないため
const fs = require('fs'), path = require('path');
const tf = require('@spotify/basic-pitch/node_modules/@tensorflow/tfjs');     // 公式パッケージが使っているのと同じ実体
const { BasicPitch } = require('@spotify/basic-pitch');
function readWav(file) { const b = fs.readFileSync(file); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4); const d = b.subarray(o + 8, o + 8 + b.readUInt32LE(o + 4)); const x = new Float32Array(d.length / 2); for (let i = 0; i < x.length; i++) x[i] = d.readInt16LE(i * 2) / 32768; return x; }
const dir = path.join(__dirname, '../../node_modules/@spotify/basic-pitch/model'); const json = JSON.parse(fs.readFileSync(path.join(dir, 'model.json'))); const bin = fs.readFileSync(path.join(dir, 'group1-shard1of1.bin'));
const model = tf.loadGraphModel(tf.io.fromMemory({ modelTopology: json.modelTopology, weightSpecs: json.weightsManifest[0].weights, weightData: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength), format: json.format }));
(async () => {
  const bp = new BasicPitch(model);
  for (const f of fs.readdirSync(__dirname + '/out22')) {
    const name = f.replace('.wav', ''); if (name.startsWith('one_') || fs.existsSync(`${__dirname}/bpout/${name}.json`)) continue;
    const frames = [], onsets = [];
    await bp.evaluateModel(readWav(`${__dirname}/out22/${f}`), (fr, on) => { frames.push(...fr); onsets.push(...on); }, () => {});
    const P = frames[0].length, buf = new Float32Array(frames.length * P * 2);
    frames.forEach((r, i) => buf.set(r, i * P)); onsets.forEach((r, i) => buf.set(r, (frames.length + i) * P));
    fs.writeFileSync(`${__dirname}/bpout/${name}.bin`, Buffer.from(buf.buffer)); fs.writeFileSync(`${__dirname}/bpout/${name}.json`, JSON.stringify({ n: frames.length, P }));
    console.log('saved', name, frames.length);
  }
  console.log('DONE');
})();
