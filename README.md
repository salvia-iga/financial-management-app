# テンバガー投資判断システム — セットアップ手順 (フェーズ2: 同期対応版)

React 18 + Vite SPA + Vercel Functions + Neon Postgres。
- データはまずlocalStorageに保存され、1.2秒のデバウンス後に /api/state 経由でNeonに同期
- /api が無い環境(ローカル開発・オフライン)では自動的にlocalStorageのみで動作
- 既存のlocalStorageデータは初回アクセス時に自動でリモートへ移行される

## 1. Neonのセットアップ (5分)
1. https://neon.tech で無料アカウント作成(クレジットカード不要)
2. プロジェクト作成 → ダッシュボードの「Connection string」をコピー
   (例: postgresql://user:pass@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require)
3. テーブル作成は不要(初回アクセス時に自動作成: kv_store)

## 2. GitHubへpush
```bash
git init && git add -A && git commit -m "initial"
gh repo create tenbagger-app --private --source=. --push
```

## 3. Vercelにインポート
1. https://vercel.com → Add New > Project → リポジトリ選択 → Deploy
2. Settings > Environment Variables に以下を追加(Production / Preview両方):
   - `DATABASE_URL`     = Neonの接続文字列
   - `BASIC_AUTH_USER`  = 任意のユーザー名
   - `BASIC_AUTH_PASS`  = 任意のパスワード
3. Deployments から Redeploy

## 4. 動作確認
- ブラウザでアクセス → Basic認証 → アプリ表示
- 銘柄を1件入力 → 別端末(スマホ)で同じURLを開く → 同じデータが見えれば同期OK
- スマホは「ホーム画面に追加」でPWAとして利用

## 更新
`git push` だけで自動デプロイ。

## アーキテクチャメモ
- `src/storage.js`   … window.storage アダプタ。書き込みデバウンス/オフラインフォールバック/初回移行
- `api/state.js`     … KVストアAPI (GET/PUT/DELETE/list)。Basic認証はmiddleware.jsが適用
- `middleware.js`    … Edge MiddlewareによるBasic認証(/api含む全パス)
- 競合解決は last-write-wins(利用者1人想定)。同時に2端末で編集しない運用を推奨

## コスト
- Vercel Hobby: ¥0 (個人・非商用)
- Neon Free: ¥0 (0.5GB / 月100 CU時間 — 本アプリは数MB程度しか使わない)
- 任意: J-Quants APIライトプラン ¥1,650/月 (株価自動取得を実装する場合)

## 次の拡張候補
1. **株価自動取得**: vercel.json に crons を追加 → api/cron-prices.js でJ-Quants日次取得 → kv_storeに保存
2. **検証タブ**: 売却記録から勝率・平均R倍数・期待値を算出
3. **バックアップ**: NeonのSQLエディタで `SELECT value FROM kv_store` をコピーするだけ
