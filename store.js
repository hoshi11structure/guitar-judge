// store.js: 曲・パート・同期・履歴の保存。端末のブラウザ内(localStorage)にだけ置く。
// 保存データには版番号 v を持たせ、アプリを更新しても古いデータを読めるように migrate で引き上げる。
(function (root) {
  'use strict';
  const KEY = 'guitar-judge.data';
  const VERSION = 1;
  const MAX_RUNS = 40;                 // 1 曲あたりに残す採点の回数

  function empty() {
    return { v: VERSION, songs: [], currentId: null, settings: { lat: 0, micLabel: '' } };
  }

  // 古い版のデータを今の版に引き上げる。版を上げる時は、ここに 1 段ずつ足す。
  function migrate(db) {
    if (!db || typeof db !== 'object' || !Array.isArray(db.songs)) return empty();
    if (!db.v) db.v = 1;
    if (!db.settings) db.settings = { lat: 0, micLabel: '' };
    for (const s of db.songs) normalizeSong(s);
    return db;
  }

  function normalizeSong(s) {
    if (!Array.isArray(s.notes)) s.notes = [];
    if (!s.settings) s.settings = { bpm: 60, offset: 0, beats: 4, tuning: 'standard', capo: 0, keepTab: true };
    if (!s.sync || !Array.isArray(s.sync.anchors)) s.sync = { kind: 'none', anchors: [] };
    if (!Array.isArray(s.parts) || !s.parts.length) s.parts = [{ name: 'パート1', s: 0 }];
    if (!s.range) s.range = { from: 0, to: s.parts.length - 1 };
    s.range.from = Math.max(0, Math.min(s.parts.length - 1, s.range.from | 0));
    s.range.to = Math.max(s.range.from, Math.min(s.parts.length - 1, s.range.to | 0));
    if (!Array.isArray(s.runs)) s.runs = [];
    if (typeof s.rate !== 'number') s.rate = 1;
    return s;
  }

  function load() {
    try { return migrate(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch (e) { return empty(); }
  }
  // 戻り値: 保存できたか(容量の上限や保存不可の設定で失敗することがある)
  function save(db) {
    try { localStorage.setItem(KEY, JSON.stringify(db)); return true; } catch (e) { return false; }
  }

  let seq = 0;
  // score: アーティファクト版の「譜面データをコピー」の形 {title, source, settings, notes}
  function newSong(score, url, videoId) {
    return normalizeSong({
      id: 's' + Date.now().toString(36) + (seq++).toString(36),
      title: score.title || '名前のない曲',
      url: url || '',
      videoId: videoId || null,
      source: score.source || { kind: 'unknown' },
      settings: Object.assign({ bpm: 60, offset: 0, beats: 4, tuning: 'standard', capo: 0 }, score.settings || {}),
      notes: (score.notes || []).map((n) => ({ t: +n.t, d: +n.d, midi: n.midi | 0, string: n.string | 0, fret: n.fret | 0, unsure: !!n.unsure, amp: 0.8 })),
      createdAt: Date.now(), updatedAt: Date.now()
    });
  }

  // 貼り付けられた譜面データの確認。問題があれば理由の文字列を返す
  function checkScore(obj) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.notes)) return '譜面データの形ではありません。アーティファクト版の「譜面データをコピー」で取った内容を貼ってください。';
    if (!obj.notes.length) return '音が1つも入っていません。';
    for (const n of obj.notes) {
      if (!(Number.isFinite(+n.t) && Number.isFinite(+n.d) && Number.isInteger(n.midi) && n.midi >= 30 && n.midi <= 100)) return '音のデータに読めない所があります。もう一度コピーし直してください。';
    }
    return null;
  }

  function addRun(song, run) {
    song.runs.push(run);
    if (song.runs.length > MAX_RUNS) song.runs.splice(0, song.runs.length - MAX_RUNS);
    song.updatedAt = Date.now();
  }

  const api = { VERSION, load, save, migrate, empty, newSong, normalizeSong, checkScore, addRun };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GT_STORE = api;
})(typeof self !== 'undefined' ? self : this);
