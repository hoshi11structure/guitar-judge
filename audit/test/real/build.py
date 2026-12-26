# 録音された本物のナイロン弦ギターの音(tonejs-instruments の guitar-nylon、素材は CC-BY 3.0)から、検証用の場面を組む。
# 素材は手元の確認にだけ使い、公開リポジトリには入れない。
# 場面ごとに「いつ・どの高さを弾いたか」の正解表を付ける。部屋の雑音と入力の大きさは実機の記録に合わせる。
import numpy as np, wave, json, os, glob
from math import gcd
from scipy.signal import resample_poly
SR = 44100
D = '/home/claude/gt/realsamples/node_modules/tonejs-instrument-guitar-nylon-wav/'
NAMES = {'C':0,'Cs':1,'D':2,'Ds':3,'E':4,'F':5,'Fs':6,'G':7,'Gs':8,'A':9,'As':10,'B':11}
def rd(p):
    w = wave.open(p); assert w.getframerate() == SR and w.getnchannels() == 1
    b = w.readframes(w.getnframes()); sw = w.getsampwidth()
    if sw == 2: x = np.frombuffer(b, '<i2') / 32768
    elif sw == 3: a = np.frombuffer(b, np.uint8).reshape(-1, 3); x = ((a[:,0].astype(np.int32) | (a[:,1].astype(np.int32) << 8) | (a[:,2].astype(np.int8).astype(np.int32) << 16))) / 8388608
    else: x = np.frombuffer(b, '<i4') / 2147483648
    return x.astype(np.float64)
SAMP = {}
for p in glob.glob(D + '*.wav'):
    n = os.path.basename(p)[:-4]; midi = 12 * (int(n[-1]) + 1) + NAMES[n[:-1]]; x = rd(p)
    i = int(np.argmax(np.abs(x) > 0.02 * np.abs(x).max())); x = x[max(0, i - 220):]     # 頭の無音を詰める(弾く5ミリ秒前から)
    SAMP[75 if n == 'D5' else midi] = x / np.abs(x).max()    # D5.wav は実際には D#5(622Hz)で録られている(pitchy の読みで確認)ので、D#5 として扱う
hz = lambda m: 440 * 2 ** ((m - 69) / 12)
def note(midi, cents=0):
    # 素材が無い高さは、いちばん近い素材の速さを変えて作る(音色は本物のまま)。cents で調弦のずれも付けられる
    src = min(SAMP, key=lambda k: abs(k - midi)); ratio = 2 ** ((midi - src) / 12 + cents / 1200)
    if abs(ratio - 1) < 1e-6: return SAMP[src].copy()
    up, down = 1000, int(round(1000 * ratio)); g = gcd(up, down); return resample_poly(SAMP[src], up // g, down // g)
def room(n, rng, db=-75):
    w = rng.normal(0, 1, n); X = np.fft.rfft(w); f = np.fft.rfftfreq(n, 1 / SR); X /= np.maximum(f, 20) ** 0.5
    x = np.fft.irfft(X, n); return x * 10 ** (db / 20) / np.sqrt(np.mean(x * x))
OPEN = [40, 45, 50, 55, 59, 64]
def string_of(m): return max([i for i, o in enumerate(OPEN) if o <= m] or [0])
def render(events, total, seed=1, peak_db=-30, ring=True, noise_db=-75):
    # events: (時刻, 音の番号, ずれセント, 大きさの差dB)。同じ弦の次の音が来たら前の音は止める。ring=False なら別の弦でも止める(手で止めた想定)
    rng = np.random.default_rng(seed); y = np.zeros(int(total * SR)); ev = sorted(events)
    for k, (t, m, c, lv) in enumerate(ev):
        s = note(m, c) * 10 ** ((peak_db + lv) / 20)
        nxt = [e[0] for e in ev[k + 1:] if (not ring or string_of(e[1]) == string_of(m)) and e[0] > t + 0.02]
        if nxt:
            L = int((nxt[0] - t + 0.02) * SR)
            if L < len(s): s = s[:L].copy(); f = int(0.03 * SR); s[-f:] *= np.linspace(1, 0, f)     # 指が触れて止まる(0.03秒)
        i = int(t * SR); s = s[:len(y) - i]; y[i:i + len(s)] += s
    return y + room(len(y), rng, noise_db)
def save(name, x, sr=SR):
    if sr != SR: g = gcd(sr, SR); x = resample_poly(x, sr // g, SR // g)
    w = wave.open(f'test/real/out/{name}.wav', 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes()); w.close()
S = {}
def scen(name, events, total=None, about='', sr=SR, **kw):
    total = total or max(e[0] for e in events) + 4.0
    save(name, render(events, total, **kw), sr)
    S[name] = dict(about=about, sr=sr, total=total, notes=[dict(t=e[0], midi=e[1], hz=hz(e[1]) * 2 ** (e[2] / 1200)) for e in sorted(events)])
rng = np.random.default_rng(3)
lv = lambda: float(rng.uniform(-6, 3))
# 1音ずつ(全素材)
for m in sorted(SAMP): scen(f'one_{m}', [(1.0, m, 0, 0)], total=1.0 + min(len(SAMP[m]) / SR, 4.5) + 0.5, about='1音だけ')
op = lambda gap=2.5, c=0: [(1.5 + i * gap, m, c, lv()) for i, m in enumerate(OPEN)]
scen('open_ring', op(), about='開放弦を6本、止めずに順に弾く(前の弦が鳴っている)')
scen('open_damped', op(), ring=False, about='開放弦を6本、前の弦を止めてから弾く')
scen('open_fast', op(0.8), about='開放弦を6本、0.8秒おきに止めずに弾く')
scen('open_detuned', [(1.5 + i * 2.5, m, c, lv()) for i, (m, c) in enumerate(zip(OPEN, [-137, -148, -75, -246, -224, -169]))], ring=False, about='6回目の実測どおりにずれた調弦(前の弦は止める)')
scen('repeat_e2', [(1.5 + i * 1.2, 40, 0, lv()) for i in range(5)], about='6弦を5回続けて弾く')
scen('repeat_e4_fast', [(1.5 + i * 0.4, 64, 0, lv()) for i in range(6)], about='1弦を0.4秒おきに6回')
for db in (-14, -45, -55): scen(f'open_damped_{-db}', op(), ring=False, peak_db=db, about=f'開放弦6本(止める)、弾いた音の最大 {db}dB')
scen('open_damped_loudroom', op(), ring=False, noise_db=-55, about='開放弦6本(止める)、部屋の雑音 -55dB')
for sr in (16000, 48000): scen(f'open_damped_{sr}', op(), ring=False, sr=sr, about=f'開放弦6本(止める)、{sr}Hz')
scen('open_ring_16000', op(), sr=16000, about='開放弦6本(止めない)、16000Hz')
# 1本の弦の上の旋律(前の音は自然に止まる)と、弦をまたぐ旋律
mel = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62]
scen('melody_80', [(1.5 + i * 0.75, m, 0, lv()) for i, m in enumerate(mel)], about='よろこびの歌の出だし(1音ずつ、0.75秒おき)')
scen('melody_fast', [(1.5 + i * 0.3, m, 0, lv()) for i, m in enumerate(mel)], about='同じ旋律を0.3秒おき')
scale = [40, 41, 43, 45, 47, 48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72, 74, 76]
scen('scale', [(1.5 + i * 0.6, m, 0, lv()) for i, m in enumerate(scale)], about='6弦開放から1弦12フレットまでの音階(弦をまたぐ時は前の弦が鳴る)')
# 同時に2音(低音とメロディ)
scen('two_notes', [(1.5, 40, 0, 0), (1.5, 64, 0, 0), (4.0, 45, 0, 0), (4.0, 60, 0, 0), (6.5, 43, 0, 0), (6.5, 59, 0, 0), (6.5, 62, 0, 0)], about='低音とメロディを同時に弾く')
# 弾いた後、長く鳴らしっぱなし
scen('long_ring', [(1.5, 45, 0, 0)], total=8.0, about='5弦を1回弾いて鳴らしっぱなし')
json.dump(S, open('test/real/out/scen.json', 'w'))
print(len(S), '場面 / 素材', len(SAMP), '音')
