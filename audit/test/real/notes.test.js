// 「音にまとめる層」を、本物のギターの録音から組んだ場面で確かめる。
// 数えるもの: 弾いた音のうち正しく出た数 / 出なかった数 / 違う高さで出た数 / 弾いていないのに出た数(余分) / 弾いてから確定までの時間
const { frames } = require('./chain.js'); const fs = require('fs');
const { NoteTracker } = require('/home/claude/guitar-judge/notes.js');
const S = JSON.parse(fs.readFileSync(__dirname + '/out/scen.json'));
const OPTS = process.env.OPTS ? JSON.parse(process.env.OPTS) : {}; const BUF = process.env.BUF ? +process.env.BUF : 0;
const cents = (a, b) => 1200 * Math.log2(a / b); const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const verbose = process.argv.includes('-v'); const only = process.argv.filter((a) => !a.startsWith('-')).slice(2);
function run(file, sc) {
  const { sr, N, frames: fr } = frames(file, Object.assign(BUF ? { buffer: BUF } : {}, process.env.HOP ? { hop: +process.env.HOP } : {})); const tr = new NoteTracker(N / sr, OPTS); const notes = [];
  for (const f of fr) for (const e of tr.push({ t: f.t, hz: f.hz, clarity: f.clarity, sub: f.sub, dt: f.dt })) if (e.type === 'note') notes.push(e);
  return { notes, noise: tr.noise };
}
const tot = { played: 0, right: 0, missed: 0, wrong: 0, extra: 0 }; const delays = []; const fails = [];
function check(name, sc, file, group) {
  const { notes, noise } = run(file, sc); const used = new Set(); let right = 0, wrong = 0, missed = 0; const detail = [];
  // 同時に弾いた音は1つの出来事として扱う(1音ずつの方式なので、どれか1つが出れば「出た」)
  const times = [...new Set(sc.notes.map((n) => n.t))];
  for (const T of times) {
    const want = sc.notes.filter((n) => n.t === T);
    const c = notes.map((e, i) => ({ e, i })).filter(({ e, i }) => !used.has(i) && e.onset > T - 0.08 && e.onset < T + 0.3);
    const hit = c.find(({ e }) => want.some((w) => Math.abs(cents(e.hz, w.hz)) < 50));
    if (hit) { used.add(hit.i); right++; delays.push(hit.e.t - T); detail.push(`○${want[0].midi}`); }
    else if (c.length) { used.add(c[0].i); wrong++; detail.push(`×${want[0].midi}→${c[0].e.hz.toFixed(0)}Hz`); }
    else { missed++; detail.push(`−${want[0].midi}`); }
  }
  const extra = notes.length - used.size;
  if (group) { tot.played += times.length; tot.right += right; tot.missed += missed; tot.wrong += wrong; tot.extra += extra; }
  const good = right === times.length && extra === 0;
  if (!good && group) fails.push(name);
  if (verbose || !group || !good) console.log(`${good ? '○' : '×'} ${name}(${sc.about}): 弾いた ${times.length} / 正しく出た ${right} / 出なかった ${missed} / 違う高さ ${wrong} / 余分 ${extra} / 物音として捨てた ${noise}${!good || verbose ? '\n     ' + detail.join(' ') + (extra ? ' | 余分: ' + notes.filter((e, i) => !used.has(i)).map((e) => `${e.onset.toFixed(2)}s ${e.hz.toFixed(0)}Hz(${e.how})`).join(' ') : '') : ''}`);
  return good;
}
const names = Object.keys(S).filter((n) => !only.length || only.some((o) => n.startsWith(o)));
let one = 0, oneOk = 0;
for (const n of names.filter((x) => x.startsWith('one_'))) { one++; const { notes } = run(`${__dirname}/out/${n}.wav`, S[n]); const w = S[n].notes[0]; const ok = notes.length === 1 && Math.abs(cents(notes[0].hz, w.hz)) < 50; if (ok) { oneOk++; delays.push(notes[0].t - w.t); } else console.log(`× ${n}: ${w.hz.toFixed(1)}Hz → ${notes.map((e) => `${e.hz.toFixed(1)}Hz(${e.how} ${e.onset.toFixed(2)}s)`).join(' ') || '出ない'}`); }
if (one) console.log(`1音だけ弾く: ${oneOk}/${one} で、1つだけ・正しい高さで出た`);
for (const n of names.filter((x) => !x.startsWith('one_') && x !== 'two_notes')) check(n, S[n], `${__dirname}/out/${n}.wav`, true);
if (names.includes('two_notes')) check('two_notes', S.two_notes, `${__dirname}/out/two_notes.wav`, false);
// 何も弾いていない音源(歩く音の模擬・部屋の音・余韻だけ)で、音が出ないこと
let ghost = 0; for (const n of ['rs_steps', 'rs_room_only', 'rs_tail_flicker']) { const { notes } = run(`/home/claude/gt/test/out/${n}.wav`, {}); ghost += notes.length; if (notes.length) console.log(`× ${n}: 弾いていないのに ${notes.map((e) => e.hz.toFixed(0) + 'Hz').join(' ')}`); }
console.log(`まとめ: 弾いた ${tot.played} / 正しく出た ${tot.right} / 出なかった ${tot.missed} / 違う高さ ${tot.wrong} / 余分 ${tot.extra} | 何も弾いていない音源での音 ${ghost} | 弾いてから確定まで 中央 ${Math.round(med(delays) * 1000)}ms 最大 ${Math.round(Math.max(...delays) * 1000)}ms | 落ちた場面: ${fails.join(', ') || 'なし'}`);
