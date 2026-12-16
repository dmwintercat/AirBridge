# AirBridge

[English](README.md) | [繁體中文](README.zh-TW.md) | **日本語**

ブラウザだけで、2 台のデバイス間でテキスト・画像・小さなファイルを送れます。アプリのインストールもアカウント登録も不要で、ファイルがサーバーを経由することはありません。

AirBridge は 6 桁のルームコードで 2 つのブラウザをペアリングし、その後はすべてのデータを直接の WebRTC DataChannel で送ります。小さな Cloudflare Worker は、両者がお互いを見つける手助けだけをします。

> **ステータス：初期の MVP。** 基本的な流れは動作し、デプロイ済みです。デスクトップの Chromium ブラウザでテスト済みで、プロジェクトオーナーの手動テストでは iPhone（Safari、モバイル回線）とコンピューター（Wi-Fi）の間でも動作しました。既知の不具合があります。実際に使う前に [docs/ROADMAP.md](docs/ROADMAP.md) を確認してください。
>
> 画面は英語・繁体字中国語・日本語に対応しています。ブラウザの言語に合わせて自動で選ばれ、ヘッダーで切り替えることもできます。

## 機能

- 一時的なルームを作成し、6 桁の数字のルームコードと共有リンクを取得
- コードの入力、リンク（`?room=123456`）を開く、または作成者の画面に表示される QR コードを読み取って参加
- 作成者の QR コードを読み取るとすぐに接続されます（QR コードに 1 回限りの招待トークンが含まれます）。コードやリンクで参加する場合は、作成者が短いデバイスコードを確認してから承認します
- プレーンテキスト、画像（プレビュー付き）、最大 100 MB のファイルを送信
- ファイルは 64 KB ずつ分割して送信し、DataChannel のバッファに応じて送信量を調整（back-pressure）
- 転送ごとの進捗と、リアルタイムの接続状態を表示
- ミニマルでモバイル優先のデザイン。ライト / ダークモードに自動対応
- ワンクリックでルームから退出。完了した転送を消去してメモリを解放
- データは何も保存されません。ページを再読み込みするとすべて消えます

## 仕組み

```mermaid
flowchart LR
  A["ブラウザ A<br/>（作成者）"] <-->|"WebSocket：ルーム制御、<br/>SDP、ICE candidate"| S["Cloudflare Worker<br/>+ ルームごとの Durable Object"]
  B["ブラウザ B<br/>（参加者）"] <-->|WebSocket| S
  A <==>|"WebRTC DataChannel<br/>テキストとファイル（P2P、DTLS）"| B
```

1. A がルームを作成し、B が同じコードで参加をリクエストします。
2. A は B のデバイスコードを確認して **許可** をクリックします。
3. Worker が WebRTC の offer、answer、ICE candidate を中継します。
4. DataChannel が開くと、すべてのデータは 2 つのブラウザ間で直接やり取りされます。

TURN サーバーはないため、厳しい NAT や企業ネットワークをまたぐ接続は失敗することがあります。

## ディレクトリ構成

```text
apps/web/          Next.js フロントエンド
apps/signaling/    Cloudflare Worker + Durable Object の signaling サーバー
packages/shared/   両方のアプリで共有する型、定数、メッセージ形式
docs/              詳細なドキュメント（繁体字中国語）
```

## クイックスタート

Node.js と npm が必要です。Node.js 24 と npm 11 でテスト済みで、最低バージョンは未検証です。

```bash
npm install
```

signaling サーバーを起動します（http://127.0.0.1:8787）：

```bash
npm run dev:signaling
```

別のターミナルで Web アプリを起動します（http://localhost:3000）：

```bash
npm run dev:web
```

ブラウザの 2 つのタブで http://localhost:3000 を開き、片方でルームを作成、もう片方で共有リンクを開いてから、リクエストを承認します。

Web アプリは `NEXT_PUBLIC_SIGNALING_URL`（デフォルトは `ws://127.0.0.1:8787/ws`）から signaling の URL を読み込みます。`apps/web/.env.local` に設定してください。

## コマンド

| コマンド | 内容 |
| --- | --- |
| `npm run dev:web` | Next.js の開発サーバー |
| `npm run dev:signaling` | signaling Worker を `wrangler dev` で実行 |
| `npm run typecheck` | Web アプリと Worker に `tsc --noEmit` を実行 |
| `npm run build:web` | Web アプリの本番ビルド |
| `npm run build:signaling` | `wrangler deploy --dry-run`（バンドルのみで、デプロイはしません） |
| `npm run lint` | Web アプリの ESLint（警告は 0 件である必要があります） |
| `npm test` | Vitest：共有ヘルパー、DataChannel プロトコル、signaling の統合テスト（ローカルの Worker を起動します） |

GitHub Actions は push と pull request のたびに typecheck、lint、テスト、両方のビルドを実行します。ブラウザの E2E テストはなく、WebRTC とスマートフォンは引き続き手動でテストしています。

## デプロイ

- **Signaling：** `cd apps/signaling` のあと、`npx wrangler login` と `npx wrangler deploy` を実行します。`NEXT_PUBLIC_SIGNALING_URL` を `wss://<あなたの worker>/ws` に設定してください。
- **Web アプリ：** Vercel（https://airbridge-jade.vercel.app）にデプロイしています。リポジトリのルートで Vercel CLI の `npx vercel@latest deploy --prod` を実行します。Vercel プロジェクトの Root Directory は `apps/web` で、依存関係はリポジトリのルートからインストールします。設定の詳細はドキュメントを参照してください。

詳細と現在の制限は [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) にあります。

## 既知の制限

- 1 つのルームに参加できるのは 2 台まで
- ファイルは最大 100 MB で、受信側ではファイル全体をメモリに保持します
- TURN によるフォールバックはありません
- signaling サーバーは `apps/signaling/wrangler.toml`（`ALLOWED_ORIGINS`）に記載されたオリジンのブラウザのみを受け付け、IP ごとに接続数を制限しています。Web アプリを別の場所でホストする場合は、このリストを更新してください

## ドキュメント

| ドキュメント | 内容 |
| --- | --- |
| [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md) | 目標、機能、検証状況 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | アーキテクチャ、プロトコル、データの流れ |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | セットアップ、テスト、ビルド、デプロイ |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 既知の不具合、リスク、優先順位 |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | Git ログに基づく変更履歴 |
| [AGENTS.md](AGENTS.md) | このリポジトリで作業する AI コーディングエージェント向けのルール |

詳細なドキュメントは繁体字中国語で書かれており、技術用語は英語のままです。

## ライセンス

[MIT](LICENSE)
