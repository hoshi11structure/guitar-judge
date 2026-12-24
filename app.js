// app.js: YouTube版。今は配置の確認用で、サンプル曲をTABレーンに表示するだけ(動画・採点などは未実装)
(function () {
  'use strict';
  const S = self.GT_SCORE;
  const $ = (id) => document.getElementById(id);
  const state = { score: S.sampleScore(), viewT: 0, results: new Map() };

  const canvas = $('lane');
  const g = canvas.getContext('2d');
  const PX = 110;                       // 1 秒あたりの幅
  const TOP = 40;
  const headX = () => canvas.clientWidth * 0.2;
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function draw() {
    const dpr = self.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const gap = (H - TOP - 22) / 5;
    const y = (string) => TOP + (string - 1) * gap;
    const x = (t) => headX() + (t - state.viewT) * PX;
    const col = { line: css('--lane-line'), pending: css('--pending'), accent: css('--accent') };
    g.strokeStyle = col.line; g.fillStyle = col.line; g.font = '10px sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
    for (let st = 1; st <= 6; st++) {
      g.lineWidth = 0.6 + st * 0.25;
      g.beginPath(); g.moveTo(0, y(st)); g.lineTo(W, y(st)); g.stroke();
      g.fillText(st + '弦', 3, y(st) - 9);
    }
    g.font = '700 13px sans-serif'; g.textAlign = 'center';
    for (const n of state.score.notes) {
      const nx = x(n.t), w = Math.max(20, Math.min(n.d, 1.2) * PX - 3);
      if (nx + w < 0 || nx > W || !n.string) continue;
      g.fillStyle = col.pending;
      g.beginPath();
      if (g.roundRect) g.roundRect(nx, y(n.string) - 10, w, 20, 5); else g.rect(nx, y(n.string) - 10, w, 20);
      g.fill();
      g.fillStyle = '#fff';
      g.fillText(String(n.fret), nx + 10, y(n.string) + 1);
    }
    g.strokeStyle = col.accent; g.lineWidth = 3;
    g.beginPath(); g.moveTo(headX(), TOP - 14); g.lineTo(headX(), H - 6); g.stroke();
  }

  $('score-title').textContent = state.score.title;
  $('score-src').textContent = '出典: このアプリに入っているサンプル(ベートーヴェン「歓喜の歌」冒頭の編曲)';
  $('st-judge').textContent = '配置の確認用です。ボタンはまだ動きません。';
  self.addEventListener('resize', draw);
  draw();
})();
