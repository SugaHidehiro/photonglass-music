# PHOTON GLASS｜景色の音

メガネ型デバイス [PHOTON GLASS](https://github.com/photonglass/photonglass) で「カメラに写る景色からジェネラティブミュージックを作る」機能を作る前に、スマホのブラウザで試すための試作です。

- **景色の音**（`index.html`）：景色の色・明るさ・ごちゃごちゃ具合・動きで、和音と音の数が変わる。シャッターでループを重ねる。
- **実験室**（`lab.html`）：シャッターで撮った景色を 16×8 の楽譜として読む。読み方は「走査線」「ビットプレーン」「セル・オートマトン」の3つ。映像のずれから頭の動き（歩調・うなずき・首振り）を取り、音に反映する。

## 試す

スマホのブラウザで GitHub Pages のページを開き、「はじめる」を押してカメラを許可します。

- 景色の音：https://sugahidehiro.github.io/photonglass-music/
- 実験室：https://sugahidehiro.github.io/photonglass-music/lab.html

iPhone は消音モードを切ってください。カメラのないパソコンでは、URL の末尾に `?demo=1` を付けると合成映像で動きます。

映像はブラウザの中だけで解析します。画像の保存や送信はしません。

## ボタン（PHOTON GLASS の5ボタンに対応）

| ボタン | 景色の音 | 実験室 |
|---|---|---|
| シャッター | いまの景色からループを1つ重ねる（最大4） | 景色を楽譜にする。長押しで、景色に追従し続ける「ライブ」に戻る |
| サブ | 停止／再開 | 再生／停止 |
| メイン | 選んだループを消す | 押している間、いまの1拍を細かく繰り返す |
| 上・下 | ループを選ぶ | モードのつまみ（しきい値／読むビット／規則） |

## 手元で動かす

カメラは HTTPS でないと使えません。手元の Mac から同じネットワークのスマホに配信するときは、待ち受ける IP アドレス用の自己署名証明書を作ってから配信します。

```sh
mkdir -p .cert
openssl req -x509 -newkey rsa:2048 -nodes -keyout .cert/key.pem -out .cert/cert.pem \
  -days 30 -subj "/CN=photonglass-music" -addext "subjectAltName=IP:<MacのIPアドレス>"
python3 serve_https.py <MacのIPアドレス>
```

スマホで `https://<MacのIPアドレス>:8443/` を開き、証明書の警告を進めます。

## 確認用スクリプト

Playwright で、合成映像を使った動作確認ができます。

```sh
PLAYWRIGHT_BROWSER=webkit node check.js
PLAYWRIGHT_BROWSER=webkit node check_lab.js
```

## おまかせ（パッチベイ）

設定が面倒なときは「おまかせ」を押すと、楽譜の作り方と3〜5本のつなぎをランダムに選びます。体の動きの入力と景色の入力を1本ずつは必ず入れ、音量や沈黙のように音が消えるつなぎは選びません。「少し変える」は、いまのつなぎ方を1か所だけ変えます。気に入ったら「URLをコピー」で共有できます。上と下の同時押しでも「おまかせ」になります（画面のない PHOTON GLASS での操作を想定）。

## ライセンス

GPL-3.0-only（PHOTON GLASS のソフトウェアに合わせています）。PHOTON GLASS を基にした試作です。

## パッチベイ

[パッチベイを開く](https://sugahidehiro.github.io/photonglass-music/patch.html)

カメラやボタンの入力をテンポや音色などにつないで試せます。「＋つなぐ」で入力と出力を選び、つなぎの量と曲線を調整します。出力ごとに基準値を設定できます。プリセットは9つ、楽譜の作り方は5つあります。

シャッターを押すと楽譜を取り直し、長押しするとライブに戻ります。サブは再生と停止の切り替えです。メイン・上・下は長押しの入力、メインはタップテンポの入力にも使えます。「URLをコピー」で設定を共有でき、「保存」で同じブラウザに名前を付けて残せます。解析に使う映像はブラウザ内で処理します。

共有 URL の `#p=` 以降は UTF-8 の JSON をパディングなしの base64url にした文字列です。Python や Max で読み込める設定の形は次のとおりです。

```json
{
  "v": 1,
  "mode": "scan",
  "base": { "cutoff": 0.3 },
  "links": [{ "input": "light", "output": "cutoff", "amount": 0.7, "curve": "linear" }]
}
```

- `mode` は `scan`、`bits`、`ca`、`bytes`、`arp` のいずれか。
- 入力 ID は OSC の `/photon/in/<ID>` に対応します。たとえば `light` は `/photon/in/light` です。
- `base` と入力値は 0〜1、`amount` は −1〜+1 です。`curve` は `linear`（直線）、`ease`（二乗）、`steps`（0、0.25、0.5、0.75、1 の5段階）です。曲線を通した入力に量を掛け、同じ出力への寄与を基準値に足し、0〜1 に収めます。

合成映像を使った確認は `PLAYWRIGHT_BROWSER=webkit node check_patch.js` で実行できます。
