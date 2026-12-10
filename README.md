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

## ライセンス

GPL-3.0-only（PHOTON GLASS のソフトウェアに合わせています）。PHOTON GLASS を基にした試作です。
