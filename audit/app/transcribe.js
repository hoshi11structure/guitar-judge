// transcribe.js: 音声から音符を起こす。
// 採譜モデルは Spotify の Basic Pitch (Apache-2.0, https://github.com/spotify/basic-pitch-ts)。
// フレームへの切り分けと音符の取り出しは同ライブラリの inference.ts / toMidi.ts の手順に沿っている。
// 違い: 音の立ち上がりが明確な撥弦楽器向けに、立ち上がりの無い音を拾う後処理(melodia trick)は省いた。
(function (root) {
  'use strict';

  const SR = 22050;
  const FFT_HOP = 256;
  const FPS = Math.floor(SR / FFT_HOP);              // 86
  const WINDOW_SAMPLES = SR * 2 - FFT_HOP;           // 43844
  const N_OVERLAP = 30;
  const OVERLAP_SAMPLES = N_OVERLAP * FFT_HOP;       // 7680
  const HOP = WINDOW_SAMPLES - OVERLAP_SAMPLES;      // 36164
  const N_PITCH = 88;
  const MIDI_OFFSET = 21;
  const ANNOT_N_FRAMES = FPS * 2;
  const WINDOW_OFFSET = (FFT_HOP / SR) * (ANNOT_N_FRAMES - WINDOW_SAMPLES / FFT_HOP) + 0.0018;

  const frameToTime = (f) => (f * FFT_HOP) / SR - WINDOW_OFFSET * Math.floor(f / ANNOT_N_FRAMES);

  // audio: 22050Hz モノラルの Float32Array。戻り値: {frames, onsets, nFrames}(各 nFrames×88)
  async function run(tf, model, audio, onProgress) {
    const padded = new Float32Array(OVERLAP_SAMPLES / 2 + audio.length);
    padded.set(audio, OVERLAP_SAMPLES / 2);
    const nWindows = Math.max(1, Math.ceil((padded.length - WINDOW_SAMPLES) / HOP) + 1);
    const keep = ANNOT_N_FRAMES - N_OVERLAP;         // 窓 1 つあたりに残すフレーム数
    const nOut = Math.floor(audio.length * (FPS / SR));
    const frames = new Float32Array(nOut * N_PITCH);
    const onsets = new Float32Array(nOut * N_PITCH);
    let done = 0;
    for (let w = 0; w < nWindows && done < nOut; w++) {
      const chunk = new Float32Array(WINDOW_SAMPLES);
      chunk.set(padded.subarray(w * HOP, Math.min(padded.length, w * HOP + WINDOW_SAMPLES)));
      const input = tf.tensor(chunk, [1, WINDOW_SAMPLES, 1]);
      const out = model.execute(input, ['Identity_1', 'Identity_2']);
      const [fr, on] = await Promise.all([out[0].data(), out[1].data()]);
      input.dispose(); out[0].dispose(); out[1].dispose();
      const take = Math.min(keep, nOut - done);
      const from = (N_OVERLAP / 2) * N_PITCH;
      frames.set(fr.subarray(from, from + take * N_PITCH), done * N_PITCH);
      onsets.set(on.subarray(from, from + take * N_PITCH), done * N_PITCH);
      done += take;
      if (onProgress) onProgress((w + 1) / nWindows);
      await new Promise((r) => setTimeout(r, 0));    // 画面を固めない
    }
    return { frames, onsets, nFrames: done };
  }

  // モデルの出力から音符を取り出す。
  // opts: onsetThresh(立ち上がりのしきい値), frameThresh(持続のしきい値),
  //       minNoteLen(最短フレーム数), minMidi, maxMidi
  function toNotes(out, opts) {
    const o = Object.assign({ onsetThresh: 0.65, frameThresh: 0.35, minNoteLen: 8, minMidi: 40, maxMidi: 88, energyTol: 11, inferOnsets: false }, opts);
    const { nFrames } = out;
    const P = N_PITCH;
    const frames = out.frames;
    const lo = Math.max(0, o.minMidi - MIDI_OFFSET);
    const hi = Math.min(P - 1, o.maxMidi - MIDI_OFFSET);

    // フレームの増分から推定した立ち上がりを、モデルの立ち上がり出力に重ねる
    let onsetMax = 0, diffMax = 0;
    const diff = new Float32Array(nFrames * P);
    for (let t = 0; t < nFrames; t++) {
      for (let p = lo; p <= hi; p++) {
        const i = t * P + p;
        if (out.onsets[i] > onsetMax) onsetMax = out.onsets[i];
        if (t >= 2) {
          const d1 = frames[i] - frames[i - P];
          const d2 = frames[i] - frames[i - 2 * P];
          const d = Math.max(0, Math.min(d1, d2));
          diff[i] = d;
          if (d > diffMax) diffMax = d;
        }
      }
    }
    const ons = new Float32Array(nFrames * P);
    const scale = o.inferOnsets && diffMax > 0 ? onsetMax / diffMax : 0;
    for (let t = 0; t < nFrames; t++) {
      for (let p = lo; p <= hi; p++) {
        const i = t * P + p;
        ons[i] = Math.max(out.onsets[i], diff[i] * scale);
      }
    }

    // 時間方向の極大がしきい値を超えた所を音の始まりとする
    const starts = [];
    for (let p = lo; p <= hi; p++) {
      for (let t = 0; t < nFrames; t++) {
        const v = ons[t * P + p];
        if (v <= o.onsetThresh) continue;
        const prev = t > 0 ? ons[(t - 1) * P + p] : -Infinity;
        const next = t < nFrames - 1 ? ons[(t + 1) * P + p] : -Infinity;
        if (v > prev && v > next) starts.push([t, p]);
      }
    }
    starts.sort((a, b) => b[0] - a[0] || b[1] - a[1]);   // 後ろから処理する

    const remain = new Float32Array(frames);
    const notes = [];
    for (const [t0, p] of starts) {
      if (t0 >= nFrames - 1) continue;
      let i = t0 + 1, k = 0;
      while (i < nFrames - 1 && k < o.energyTol) {
        if (remain[i * P + p] < o.frameThresh) k++; else k = 0;
        i++;
      }
      i -= k;
      if (i - t0 <= o.minNoteLen) continue;
      let amp = 0;
      for (let j = t0; j < i; j++) {
        amp += frames[j * P + p];
        remain[j * P + p] = 0;
        if (p < P - 1) remain[j * P + p + 1] = 0;
        if (p > 0) remain[j * P + p - 1] = 0;
      }
      const t = frameToTime(t0);
      notes.push({ t: Math.max(0, t), d: frameToTime(i) - t, midi: p + MIDI_OFFSET, amp: amp / (i - t0), on: ons[t0 * P + p] });
    }
    notes.sort((a, b) => a.t - b.t || a.midi - b.midi);
    return notes;
  }

  const api = { SR, run, toNotes };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GT_TRANSCRIBE = api;
})(typeof self !== 'undefined' ? self : this);
