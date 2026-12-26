// 保存したモデル出力に、公式の後処理(outputToNotesPoly)を設定を変えて当てる。設定はすべて公式の関数が用意している引数
const fs = require('fs'); const { outputToNotesPoly, noteFramesToTime } = require('@spotify/basic-pitch');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
const CFG = {
  'Python既定 + ギターの音域(73〜1400Hz)': [0.5, 0.3, 11, true, 1400, 73],
  'Python既定 + 音域 + 弾き始めの推定なし': [0.5, 0.3, 11, false, 1400, 73],
  'Python既定 + 音域 + 弾き始めのない音を足さない': [0.5, 0.3, 11, true, 1400, 73, false],
  'Python既定 + 音域 + 推定なし + 弾き始めのない音を足さない': [0.5, 0.3, 11, false, 1400, 73, false],
};
const names = fs.readdirSync(__dirname + '/bpout').filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', ''));
const data = {}; for (const n of names) { const m = JSON.parse(fs.readFileSync(`${__dirname}/bpout/${n}.json`)); const b = fs.readFileSync(`${__dirname}/bpout/${n}.bin`); const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4); const fr = [], on = []; for (let i = 0; i < m.n; i++) { fr.push(f.slice(i * m.P, (i + 1) * m.P)); on.push(f.slice((m.n + i) * m.P, (m.n + i + 1) * m.P)); } data[n] = { fr, on }; }
console.log('場面', names.length);
for (const [label, c] of Object.entries(CFG)) {
  const T = { played: 0, right: 0, extra: 0, oct: 0, ghost: 0 }; const per = [];
  for (const n of names) {
    const d = data[n]; const notes = noteFramesToTime(outputToNotesPoly(d.fr.map((r) => r.slice()), d.on.map((r) => r.slice()), ...c)).map((x) => ({ t: x.startTimeSeconds, midi: x.pitchMidi }));
    const sc = S[n] || { notes: [] }; const used = new Set(); let right = 0;
    for (const w of sc.notes) { const want = Math.round(69 + 12 * Math.log2(w.hz / 440)); const j = notes.findIndex((x, i) => !used.has(i) && x.midi === want && Math.abs(x.t - w.t) < 0.12); if (j >= 0) { used.add(j); right++; } }
    const extra = notes.filter((x, i) => !used.has(i)); const oct = extra.filter((x) => sc.notes.some((w) => Math.abs(x.t - w.t) < 0.12 && [12, 19, 24, 28].includes(x.midi - Math.round(69 + 12 * Math.log2(w.hz / 440))))).length;
    if (sc.notes.length) { T.played += sc.notes.length; T.right += right; T.extra += extra.length; T.oct += oct; } else T.ghost += extra.length;
    per.push(`${n} ${right}/${sc.notes.length}+${extra.length}`);
  }
  console.log(`${label}: 弾いた ${T.played} / 正しく出た ${T.right} / 余分 ${T.extra}(うち弾いた音の倍音の高さ ${T.oct}) / 何も弾いていない音源での音 ${T.ghost}`);
  if (process.argv.includes('-v')) console.log('    ' + per.join(' | '));
}
