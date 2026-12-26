# テスト用の音源を作る: GMサウンドフォントのナイロンギターでサンプル曲を演奏
import os, json, wave, sys
import numpy as np
import pretty_midi, tinysoundfont
SF = os.path.join(os.path.dirname(pretty_midi.__file__), 'TimGM6mb.sf2')
SR = 44100
# (slot, len, midi) 16分=1スロット
PIECE = [(0,4,64),(4,4,64),(8,4,65),(12,4,67),(0,8,48),(8,8,48),
         (16,4,67),(20,4,65),(24,4,64),(28,4,62),(16,8,43),(24,8,43),
         (32,4,60),(36,4,60),(40,4,62),(44,4,64),(32,8,48),(40,8,48),
         (48,6,64),(54,2,62),(56,8,62),(48,8,43),(56,8,43)]

def render(notes, total, vel=90, noise=0.0, seed=1):
    """notes: [(t_on, dur, midi, vel)] seconds"""
    synth = tinysoundfont.Synth(samplerate=SR)
    sf = synth.sfload(SF)
    synth.program_select(0, sf, 0, 24)  # Acoustic Guitar (nylon)
    ev = []
    for (t, d, m, v) in notes:
        ev.append((t, 1, m, v)); ev.append((t + d, 0, m, 0))
    ev.sort(key=lambda e: (e[0], e[1]))
    out = []; pos = 0
    for (t, on, m, v) in ev:
        n = int(round(t * SR)) - pos
        if n > 0:
            out.append(np.frombuffer(synth.generate(n), dtype=np.float32).copy()); pos += n
        if on: synth.noteon(0, m, v)
        else: synth.noteoff(0, m)
    n = int(total * SR) - pos
    if n > 0: out.append(np.frombuffer(synth.generate(n), dtype=np.float32).copy())
    x = np.concatenate(out).reshape(-1, 2).mean(axis=1)
    x = x / (np.abs(x).max() + 1e-9) * 0.5
    if noise > 0:
        rng = np.random.default_rng(seed); x = x + rng.normal(0, noise, len(x)).astype(np.float32)
    return x.astype(np.float32)

def save(name, x, sr=SR):
    with wave.open(name, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes())

def resample(x, sr_to):
    import math
    from numpy import interp
    # 簡易ローパス+線形補間(テスト用)
    k = np.sinc(np.arange(-32, 33) * (sr_to / SR)) * np.hanning(65); k /= k.sum()
    y = np.convolve(x, k, mode='same')
    n = int(len(x) * sr_to / SR)
    return interp(np.arange(n) * SR / sr_to, np.arange(len(x)), y).astype(np.float32)

def perf(bpm=80, lead=1.0, jitter=0.0, edits=None, seed=3, ring=1.6, piece=None):
    rng = np.random.default_rng(seed)
    g = 60.0 / bpm / 4
    notes = []; truth = []
    for i, (s, l, m) in enumerate(piece or PIECE):
        e = (edits or {}).get(i)
        if e == 'skip':
            truth.append(dict(i=i, slot=s, midi=m, played=None)); continue
        mm = m + e if isinstance(e, int) else m
        t = lead + s * g + (rng.normal(0, jitter) if jitter else 0)
        v = int(rng.integers(70, 110))
        notes.append((t, max(l * g * ring, 0.4), mm, v))
        truth.append(dict(i=i, slot=s, midi=m, played=mm, t=t))
    total = lead + (max(p[0] + p[1] for p in (piece or PIECE))) * g + 2.0
    return notes, truth, total

os.makedirs('test/out', exist_ok=True)
cases = {
  'ok80':    dict(bpm=80),
  'slow60j': dict(bpm=60, jitter=0.03, lead=1.7),
  # 5番目の音(バスC3)を抜かす / 2番目のメロディを半音上 / 9番目を1オクターブ上 / 14番目を全音下
  'errors':  dict(bpm=80, edits={4:'skip', 2:1, 9:12, 14:-2}),
}
# 調整に使っていない検証用の曲: アルペジオ(8分)と 5 音の和音、低音弦を含む
ARP = []
for bar, ch in enumerate([[45,52,57,60,64,60,57,52],[50,57,62,65,69,65,62,57],[40,47,52,56,59,64,59,56]]):
    for k, m in enumerate(ch): ARP.append((bar*16 + k*2, 6, m))
for m in [45,52,57,60,64]: ARP.append((48, 16, m))
cases.update({
  'arp90':    dict(bpm=90, piece=ARP, ring=1.0),
  'arp120':   dict(bpm=120, piece=ARP, ring=1.0, jitter=0.012, seed=7),
  # 3番を半音下 / 10番を抜かす / 13番を1オクターブ下 / 20番を全音上 / 和音の26番(57)を抜かす
  'arperr':   dict(bpm=90, piece=ARP, ring=1.0, edits={3:-1, 10:'skip', 13:-12, 20:2, 26:'skip'}),
})
cases.update({
  # 画面のカウント(0.4秒+4拍)に合わせて弾き始める演奏。仮のマイク入力として流す
  'live80':    dict(bpm=80, lead=3.4),
  'live80err': dict(bpm=80, lead=3.4, edits={4:'skip', 2:1, 14:-2}),
  'live80late': dict(bpm=80, lead=3.5),
  'live100':   dict(bpm=100, lead=2.8),
})
meta = {'piece': PIECE, 'arp': ARP, 'cases': {}}
for name, kw in cases.items():
    notes, truth, total = perf(**kw)
    x = render(notes, total, noise=0.004 if name == 'arp120' else 0.002)
    save(f'test/out/{name}.wav', x)
    save(f'test/out/{name}_22k.wav', resample(x, 22050), 22050)
    meta['cases'][name] = dict(truth=truth, bpm=kw.get('bpm', 80), lead=kw.get('lead', 1.0), piece='arp' if kw.get('piece') else 'piece')
json.dump(meta, open('test/out/meta.json', 'w'))
print('done', {k: len(v['truth']) for k, v in meta['cases'].items()})
