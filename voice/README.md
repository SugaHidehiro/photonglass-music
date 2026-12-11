# 景色を声にする

https://sugahidehiro.github.io/photonglass-music/voice/

人の声だけで学習した小さなAIに、声の代わりに景色を渡して音にさせる試作です。計算はすべてブラウザの中で行い、映像は送信も保存もしません。

- **AIの中に割り込ませる**：AIの1層目の出力（128行の数値）を、景色の明るさに置き換えます。
- **声だと思わせて渡す**：景色を声のメル・スペクトログラムとみなし、AIの入口に渡します。

## 中身

| ファイル | 役割 |
|---|---|
| `index.html` | カメラと操作の画面 |
| `worker.js` | 景色を左から右へ読み、音の断片を作る |
| `worklet.js` | 断片をつないで鳴らす |
| `engine.js`、`kernel.c` | HiFi-GAN の計算（WASM SIMD。`kernel.c` は `engine.js` に埋め込んだ WASM の元のコード） |
| `model.bin`、`model.json` | 学習済みの重み |

## クレジット

重みは [HiFi-GAN](https://github.com/jik876/hifi-gan)（Jungil Kong ほか、MIT License）が配布している LJ_V2 を、ブラウザで読める形に直したものです。ライセンスの全文は `LICENSE-HiFi-GAN.txt` にあります。学習データは [LJ Speech](https://keithito.com/LJ-Speech-Dataset/) です。
