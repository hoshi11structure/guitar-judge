// 監査: 今の読み取り(pitchy を参照元の設定のまま)を、本物のギターの音で点検する
const { frames } = require('./chain.js'); const fs = require('fs');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
const cents = (a, b) => 1200 * Math.log2(a / b), ok = (f) => f.clarity > 0.9 && f.hz > 60 && f.hz < 1400;
const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
// A1/A2/C3/C4: 1音ずつ
const rows = []; let oct = 0, wrong = 0, unread = 0;
for (const name of Object.keys(S).filter((n) => n.startsWith('one_'))) {
  const n = S[name].notes[0]; const { frames: fr } = frames(`${__dirname}/out/${name}.wav`);
  const w = fr.filter((f) => f.t > n.t + 0.05 && f.t < n.t + 2.0), acc = w.filter(ok);
  const good = acc.filter((f) => Math.abs(cents(f.hz, n.hz)) < 50), o = acc.filter((f) => { const c = Math.abs(cents(f.hz, n.hz)); return Math.abs(c - 1200) < 60 || Math.abs(c - 1902) < 60 || Math.abs(c - 2400) < 60; });
  const first = acc.find((f) => Math.abs(cents(f.hz, n.hz)) < 50);
  if (!good.length) unread++; oct += o.length; wrong += acc.length - good.length - o.length;
  const cs = good.map((f) => cents(f.hz, n.hz));
  rows.push({ midi: n.midi, hz: n.hz.toFixed(1), read: good.length ? med(good.map((f) => f.hz)).toFixed(1) : '-', dev: good.length ? Math.round(med(cs)) : null, spread: good.length ? Math.round(Math.max(...cs) - Math.min(...cs)) : null, cover: Math.round((100 * good.length) / w.length), delay: first ? Math.round((first.t - n.t) * 1000) : null, o: o.length, bad: acc.length - good.length - o.length });
}
console.log('1音ずつ(29音、弾いてから2秒間):');
console.log('  音 / 正しい高さ / 読み / ずれ(セント) / 読みの動き(セント) / 読めた割合 / 最初に読めるまで / オクターブ違い / その他の誤り');
for (const r of rows) console.log(`  ${r.midi} ${r.hz} ${r.read} ${r.dev} ${r.spread} ${r.cover}% ${r.delay}ms ${r.o} ${r.bad}`);
const v = rows.filter((r) => r.dev != null);
console.log(`まとめ: 読めなかった音 ${unread}/29 / ずれの最大 ${Math.max(...v.map((r) => Math.abs(r.dev)))}セント / 読みの動きの中央 ${med(v.map((r) => r.spread))}セント・最大 ${Math.max(...v.map((r) => r.spread))}セント / 読めた割合の最小 ${Math.min(...rows.map((r) => r.cover))}% / 最初に読めるまでの中央 ${med(v.map((r) => r.delay))}ms・最大 ${Math.max(...v.map((r) => r.delay))}ms / オクターブ違いの読み ${oct}回 / その他の誤り ${wrong}回`);
// 6回目のページの出し方(同じ高さが3回続いたら1行、80セント離れたら次の行)で、場面ごとに何行出るか
function page6(fr) { const lines = []; let cur = null; for (const f of fr) { if (!ok(f)) { if (cur && f.t - cur.last > 0.3) { if (cur.hz.length >= 3) lines.push(cur); cur = null; } continue; } if (cur && Math.abs(cents(f.hz, med(cur.hz))) > 80) { if (cur.hz.length >= 3) lines.push(cur); cur = null; } if (!cur) cur = { t: f.t, hz: [] }; cur.hz.push(f.hz); cur.last = f.t; } if (cur && cur.hz.length >= 3) lines.push(cur); return lines; }
console.log('\n6回目のページの出し方で、弾いた回数に対して何行出るか:');
for (const name of Object.keys(S).filter((n) => !n.startsWith('one_'))) {
  const sc = S[name]; const { frames: fr } = frames(`${__dirname}/out/${name}.wav`); const lines = page6(fr);
  const right = lines.filter((l) => sc.notes.some((n) => Math.abs(cents(med(l.hz), n.hz)) < 50 && l.t > n.t)).length;
  console.log(`  ${name}(${sc.about}): 弾いた ${sc.notes.length} → ${lines.length}行、うち弾いた高さと合う行 ${right}、合わない行 ${lines.length - right}`);
}
