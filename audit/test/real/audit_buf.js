const { frames } = require('./chain.js'); const fs = require('fs');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
const cents = (a, b) => 1200 * Math.log2(a / b); const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
for (const buffer of [8192, 4096, 2048]) for (const cl of [0.9, 0.8]) {
  let cover = [], oct = 0, bad = 0, delays = [], lowCover = [], hiCover = [], unread = [];
  for (const name of Object.keys(S).filter((n) => n.startsWith('one_'))) {
    const n = S[name].notes[0]; if (n.midi < 38) continue;
    const { frames: fr } = frames(`${__dirname}/out/${name}.wav`, { buffer });
    const w = fr.filter((f) => f.t > n.t + 0.05 && f.t < n.t + 1.0), acc = w.filter((f) => f.clarity > cl && f.hz > 60 && f.hz < 1400);
    const good = acc.filter((f) => Math.abs(cents(f.hz, n.hz)) < 50);
    const o = acc.filter((f) => { const c = Math.abs(cents(f.hz, n.hz)); return Math.abs(c - 1200) < 60 || Math.abs(c - 1902) < 60 || Math.abs(c - 2400) < 60; }).length;
    oct += o; bad += acc.length - good.length - o; const c = Math.round(100 * good.length / w.length); cover.push(c); (n.midi < 64 ? lowCover : hiCover).push(c);
    const first = acc.find((f) => Math.abs(cents(f.hz, n.hz)) < 50); if (first) delays.push(Math.round((first.t - n.t) * 1000)); else unread.push(n.midi);
  }
  console.log(`バッファ ${buffer} / はっきり度 ${cl} 超: 弾いて1秒間に読めた割合 低い音(E4未満)の最小 ${Math.min(...lowCover)}%・中央 ${med(lowCover)}% / 高い音(E4以上)の最小 ${Math.min(...hiCover)}%・中央 ${med(hiCover)}% / 読めない音 [${unread}] / 最初に読めるまで 中央 ${med(delays)}ms 最大 ${Math.max(...delays)}ms / オクターブ違い ${oct} / その他の誤り ${bad}`);
}
const { frames: fr } = frames(`${__dirname}/out/one_74.wav`);
console.log('D5(587.3Hz)の読み:', fr.filter((f) => f.t > 1.05 && f.t < 2.2).map((f) => `${f.hz.toFixed(0)}(${f.clarity.toFixed(2)})`).join(' '));
