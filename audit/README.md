# 音の認識の検証道具(引き継ぎ用)

この枝(audit-tools)は検証用です。公開ページ(main)には含めません。
元の作業場所は `/home/claude/gt`。スクリプト内の絶対パスはその場所を前提にしているので、同じ場所に置き直して使います。

## 置き直し

```
mkdir -p /home/claude/gt && cp -r audit/* /home/claude/gt/ && cd /home/claude/gt
npm install                      # @spotify/basic-pitch, @tensorflow/tfjs, puppeteer-core
mkdir -p realsamples && cd realsamples && npm init -y && npm install tonejs-instrument-guitar-nylon-wav && cd ..
git clone https://github.com/hoshi11structure/guitar-judge /home/claude/guitar-judge   # notes.js, vendor/pitchy.js を参照する
python3 test/real/build.py       # 1音ずつの本物の録音から47場面を作る(test/real/out)
```

## 何があるか

- `test/real/chain.js` ブラウザと同じ処理(フィルタ→pitchy)をNodeで再現する
- `test/real/notes.test.js` チューナー方式+まとめる層(notes.js)を場面ごとに採点する
- `test/real/bp_official.test.js` Basic Pitch 公式パッケージ+公式の後処理で採点する
- `test/real/bp_sweep.js` 保存済みのモデル出力に対して後処理の引数を比べる
- `test/test_page7.js` 検証ページ(7回目用)をヘッドレスChromeで動かす
- `vendor_build/` pitchy と Basic Pitch を1ファイルにまとめる入口

## 次にやること: GuitarSet で採点する

1. `https://zenodo.org/record/3371780/files/annotation.zip?download=1` と、同じレコードのマイク録音(audio_mono-mic)を落とす。落としたものは専用の空ディレクトリに展開する。
2. 正解は JAMS。`annotations` のうち `namespace == "note_midi"` が6つあり、`annotation_metadata.data_source` が弦(0 = 6弦 … 5 = 1弦)。`data` の各要素は `time`(秒)、`duration`(秒)、`value`(MIDI番号、小数)。
3. 採点の基準は音楽情報検索の標準に合わせる: 弾き始め ±50ms、高さ ±50セントで一致。適合率・再現率・F値を出す。
4. まず solo(単音中心)と comp(和音)を分けて、それぞれ10〜20本で見る。
5. 2方式を同じ正解で採点する: (a) pitchy+notes.js、(b) Basic Pitch(引数は 0.5 / 0.3 / 11 / inferOnsets=false / 73〜1400Hz / melodiaTrick=false)。
6. 結果を「音の認識の監査_結果」に足し、×を直す。

注意: GuitarSet はスチール弦のアコースティックギターで、クラシックギター(ナイロン弦)ではない。クラシックギターの録音は GAPS があるが、入手先は未確認。
