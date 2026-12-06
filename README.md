# Heavy Rotation

Spotify、Apple Music、YouTube Music の再生記録をまとめて、週間・月間・年間のランキングを音楽番組のように発表するウェブアプリ。

```sh
npm install
npm run dev      # http://127.0.0.1:5173
npm test         # 読み込み・名寄せ・集計のテスト
npm run model    # Blender でレコード盤のモデル (public/vinyl.glb) を作り直す
npm run deploy   # Cloudflare Pages に公開（初回は npx wrangler login）
```

公開版: https://heavy-rotation-b44.pages.dev
再生記録は見ている人のブラウザ（IndexedDB）にだけ保存され、サーバーには送りません。公開版で使えるのは ListenBrainz とファイル読み込みです（Spotify / Apple Music / YouTube Music のログインはキーや補助サーバーが必要なので、手元の `npm run dev` のみ）。

## 最初に一度だけ: ログイン用のキー
`.env.example` を `.env` にコピーして、使うサービスの値だけ入れ、`npm run dev` を起動し直します。あとは画面のログインボタンを押すだけです。

| サービス | 必要なもの | 手順 |
|---|---|---|
| Spotify | 無料 | developer.spotify.com/dashboard でアプリを作成、Redirect URI に `http://127.0.0.1:5173/`、Client ID を `VITE_SPOTIFY_CLIENT_ID` に |
| Apple Music | **有料の Apple Developer Program** | Keys で MusicKit を有効にした鍵 (.p8) を作り、`npm run apple:token -- AuthKey_XXXX.p8 <Team ID> <Key ID>` の出力を `.env` に。180日ごとに作り直し |
| YouTube Music | 無料（Google Cloud） | YouTube Data API v3 を有効にし、OAuth クライアント（テレビと入力が限られたデバイス）の ID と secret を `YTMUSIC_CLIENT_ID` / `YTMUSIC_CLIENT_SECRET` に。`npm run yt:install` を一度実行 |
| ListenBrainz（任意） | 無料・キー不要 | listenbrainz.org でアカウントを作り、画面にユーザー名を入れるだけ |
| Last.fm（任意） | **有料の Last.fm Pro** | API キーを `VITE_LASTFM_API_KEY` に。未設定なら画面に出しません |

YouTube Music には公式の再生履歴 API がないため、非公式ライブラリ [ytmusicapi](https://github.com/sigma67/ytmusicapi) を使う小さな補助サーバー（`tools/ytmusic_server.py`）を `npm run dev` と一緒に起動します。YouTube 側の変更で動かなくなることがあり、利用規約上もグレーな使い方なので、自分のアカウントでの個人利用にとどめてください。

## 常に最新にする仕組み
- 開いたとき、5分ごと、タブに戻ったとき、放送を始める直前に、ログイン中の全サービスから前回の続きを取り込みます。
- **Spotify**: 再生日時つきで直近50曲が取れます。
- **Apple Music / YouTube Music**: 「最近再生した曲」の一覧しか取れず、再生日時がありません。前回の一覧と比べて新しく先頭に来た曲を「前回から今までに聴いた曲」として数え、時刻はその間に割り振ります。そのため:
  - ログイン前の再生は取れません（過去の分はファイルで追加）。
  - 前回から聴いた曲が一覧の長さ（Apple は最大50曲、YouTube は約200曲）を超えると取りこぼします。
  - 前回の同期から次の同期までに同じ曲を何度聴いても1回になります。こまめに開いておくほど正確です。
- **ListenBrainz**: 24時間記録しているので、アプリを閉じている間の再生も漏れません。どのアプリで聴いたかも記録されるので、Spotify / Apple Music / YouTube の回数にそのまま振り分けます（分からない分は「ListenBrainz」）。ListenBrainz の設定（Connect services）から Spotify や Last.fm の記録を取り込めます。
- **Last.fm**: 同じく24時間記録しています。アプリを閉じている間の再生も漏れません。Apple Music / YouTube Music も scrobble しておけば日時つきで入ります。
- 同じ再生が複数の経路から届いても（例: Spotify と、その Last.fm 記録）、同じ曲が6分以内なら1回として数えます。
- チャートは今日までの 7 日 / 30 日 / 365 日です。古いファイルしかない場合は、その最後の日までで集計します。

## YouTube の履歴を曲の再生にする
Google Takeout の `watch-history.json` を読み込むと、各動画を YouTube Music の情報と照らし合わせ、公式 MV・ライブ映像・公式音源を見た回数を「その曲を聴いた回数」として数えます（例: 「米津玄師 - KICK BACK」の MV → 「KICKBACK / 米津玄師」）。音楽以外の動画は数えません。照らし合わせるのは、音楽らしいタイトルの動画と、すでに聴いているアーティストのチャンネルの動画だけです。

## ファイルで過去の分を入れる
| サービス | ファイル |
|---|---|
| Spotify | プライバシー設定から「拡張ストリーミング履歴」を請求 → `Streaming_History_Audio_*.json`（全部まとめて選べます） |
| Apple Music | privacy.apple.com でデータを請求 → `Apple Music - Play History Daily Tracks.csv` |
| YouTube Music | Google Takeout で形式を JSON にして書き出し → `watch-history.json` |

読み込んだ記録はブラウザの IndexedDB に残ります。

## 放送の流れ
1曲ごとに「第N位」のカード → 大画面（CDTV と同じ流れ）。上位3曲はカードの前に前回の順位と再生回数を見せ、心音に合わせて焦らします。1位の前は暗転してドラムロール。効果音は Web Audio で合成しています。

## ランキング中の MV / ライブ映像 / サビ
大画面では YouTube の公式 MV を全画面で流します。MV がなければ同じアーティストのライブ映像、それもだめなら公式音源（アーティスト写真とジャケットを表示）。カバー、歌ってみた、ダンス練習、歌詞動画は選びません。
- **全曲サビをフルで**: YouTube の「最も再生された部分」（ヒートマップ）からサビの区間を割り出し、その区間が終わるまで次に進みません（20〜45秒）。ヒートマップがない動画は全体の3割の位置から30秒。カードを出している間に無音で読み込んでおき、大画面に切り替わった瞬間に音が出ます。
- **ビジュアライザー**: 試聴音源を流しているときは実際の音のスペクトル。YouTube の音はブラウザから解析できないため、動画のときは試聴音源から測ったテンポに合わせて動きます（拍の位置までは合いません）。
- **アーティスト写真**: YouTube Music のアーティストページの写真を背景に使います。
- 動画の検索は `functions/yt/videos.js`（Cloudflare Pages Functions。`npm run dev` でも同じコードが動きます）で行います。ログインやキーは不要です。YouTube 側の変更で検索できなくなったときは、これまでどおりジャケットを表示します。
- 大手レーベルの公式 MV の多くは、YouTube 以外での再生が禁止されています。その場合は次の候補を試し、全部だめならジャケット（上位3曲は試聴音源）に戻します。再生できなかった動画は覚えておき、次の放送からは候補から外します。

## ランキングの決め方
- 全サービスの再生回数を合算します。Spotify は 30 秒以上の再生だけを数えます。
- 同じ曲はサービスをまたいで名寄せします。曲名の (feat. …)・Remaster・「Official Music Video」などの表記揺れを取り除き、アーティストが1人でも共通していれば同じ曲として扱います。
- YouTube は YouTube Music の再生と、公式チャンネルや MV と判断できる動画だけを数えます。
- 直前の同じ長さの期間と比べて順位の上下を出します。

操作: `→` か `Space` で次へ、`Esc` で最終チャートへ。
