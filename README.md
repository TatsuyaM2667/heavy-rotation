# Heavy Rotation

Spotify、Apple Music、YouTube Music の再生記録をまとめて、週間・月間・年間のランキングを音楽番組のように発表するウェブアプリ。

```sh
npm install
npm run dev      # http://127.0.0.1:5173
npm test         # 読み込み・名寄せ・集計のテスト
npm run model    # Blender でレコード盤のモデル (public/vinyl.glb) を作り直す
```

## 再生記録の入れ方
| サービス | ファイル |
|---|---|
| Spotify | プライバシー設定から「拡張ストリーミング履歴」を請求 → `Streaming_History_Audio_*.json`（全部まとめて選べます） |
| Apple Music | privacy.apple.com でデータを請求 → `Apple Music - Play History Daily Tracks.csv` |
| YouTube Music | Google Takeout で形式を JSON にして書き出し → `watch-history.json` |
| Spotify（直近） | developer.spotify.com でアプリを作り、Redirect URI に `http://127.0.0.1:5173/` を登録して Client ID を入力 |

読み込んだ記録はブラウザの IndexedDB に残り、外部には送信しません（ジャケット画像と試聴音源の検索で iTunes Search API に曲名とアーティスト名だけを送ります）。

## ランキングの決め方
- 全サービスの再生回数を合算します。Spotify は 30 秒以上の再生だけを数えます。
- 同じ曲はサービスをまたいで名寄せします。曲名の (feat. …)・Remaster・「Official Music Video」などの表記揺れを取り除き、アーティストが1人でも共通していれば同じ曲として扱います。
- YouTube は YouTube Music の再生と、公式チャンネルや MV と判断できる動画だけを数えます。
- 期間は、記録の中で一番新しい再生から遡った 7 日 / 30 日 / 365 日です。その前の同じ長さの期間と比べて順位の上下を出します。

操作: `→` か `Space` で次へ、`Esc` で最終チャートへ。
