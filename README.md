# Heavy Rotation

Spotify、Apple Music、YouTube Music の再生記録をまとめて、週間・月間・年間のランキングを音楽番組のように発表するウェブアプリ。

```sh
npm install
npm run dev      # http://127.0.0.1:5173
npm test         # 読み込み・名寄せ・集計のテスト
npm run model    # Blender でレコード盤のモデル (public/vinyl.glb) を作り直す
```

## 最初に一度だけ: ログイン用のキー
`.env.example` を `.env` にコピーして2つの値を入れ、`npm run dev` を起動し直します。これで画面はログインボタンを押すだけになります。

- **Spotify**: https://developer.spotify.com/dashboard でアプリを作成。Redirect URI に `http://127.0.0.1:5173/` を登録し、Web API にチェック。表示された Client ID を `VITE_SPOTIFY_CLIENT_ID` に。
- **Last.fm**: https://www.last.fm/api/account/create で API キーを発行（その場で発行されます）。`VITE_LASTFM_API_KEY` に。

## 常に最新にする仕組み
- 開いたとき、5分ごと、タブに戻ったとき、放送を始める直前に、前回の続きから再生を取り込みます。
- **Spotify でログイン**: 直近の再生を取り込みます。Spotify が覚えているのは直近50曲だけなので、前回から50曲以上聴いていると取りこぼしが出ます（画面でお知らせします）。
- **Last.fm のユーザー名をつなぐ**: Last.fm が24時間記録している全履歴を取り込みます。Apple Music や YouTube Music の再生も、Last.fm に記録（scrobble）していればここから入ります。
  - Spotify: 設定 → アプリ → Last.fm と連携
  - YouTube Music: ブラウザ拡張の Web Scrobbler
  - Apple Music: Mac は Last.fm デスクトップアプリ、iPhone は scrobble 対応のアプリ
- 同じ再生が複数の経路から届いても（例: Spotify と、その Last.fm 記録）、同じ曲が6分以内なら1回として数えます。
- チャートは今日までの 7 日 / 30 日 / 365 日です。古いファイルしかない場合は、その最後の日までで集計します。

## ファイルで過去の分を入れる
| サービス | ファイル |
|---|---|
| Spotify | プライバシー設定から「拡張ストリーミング履歴」を請求 → `Streaming_History_Audio_*.json`（全部まとめて選べます） |
| Apple Music | privacy.apple.com でデータを請求 → `Apple Music - Play History Daily Tracks.csv` |
| YouTube Music | Google Takeout で形式を JSON にして書き出し → `watch-history.json` |

読み込んだ記録はブラウザの IndexedDB に残ります。

## ランキングの決め方
- 全サービスの再生回数を合算します。Spotify は 30 秒以上の再生だけを数えます。
- 同じ曲はサービスをまたいで名寄せします。曲名の (feat. …)・Remaster・「Official Music Video」などの表記揺れを取り除き、アーティストが1人でも共通していれば同じ曲として扱います。
- YouTube は YouTube Music の再生と、公式チャンネルや MV と判断できる動画だけを数えます。
- 直前の同じ長さの期間と比べて順位の上下を出します。

操作: `→` か `Space` で次へ、`Esc` で最終チャートへ。
