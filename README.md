# claude-sdk-harness

Claude Agent SDK を使った GitHub Actions 向けエージェント・ハーネスの設計と運用ドキュメントです。実装済みの機能と今後の設計案を区別し、存在が確認できていない CLI、キャッシュ、外部連携を実装済みとして扱いません。

## ドキュメント

ドキュメントサイトは [Blume](https://useblume.dev/) で構築しています。Node.js 22.19 以上が必要です。

```sh
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

サイトを検証するには `corepack pnpm --dir docs/site build` と `corepack pnpm --dir docs/site run doctor` を実行します。

## Nix 開発環境

`flake.nix` と `flake.lock` は開発シェル用の Node.js 環境を固定します。Nix がインストール済みなら `nix develop` で入れます。`proofs/` の検査に使う Lean 4 は、別のシェル `nix develop .#lean` に分けています。Nix がない環境では Node.js 22.19 以上、Corepack、pnpm 9.15.4 を使ってください。プロジェクト独自の Nix binary cache はありません。Nix の substituter（標準では `cache.nixos.org`）は利用者の Nix 設定に依存します。GitHub Actions では、CI の Lean の検査だけが Nix を使います。dispatcher と role workflows は Nix を使いません。role workflows は、`.github/agent` の pnpm store を `actions/cache` でキャッシュしています。lock の更新手順と validation コマンドは [`docs/site/docs/nix.md`](docs/site/docs/nix.md) に記載しています。

## 状態と責任範囲

設定はルートの `agent.config.ts`、ランタイムは非公開パッケージ `.github/agent`、起動・役割ごとの権限は `.github/workflows` が担います。実行入口は owner-authored issue comment のみで、GitHub App が owner の名前で投稿した comment と、owner 以外による再実行は拒否します。手動 `workflow_dispatch` はありません。現行の owner-login 完全一致条件では organization-owned repository を通常の個人コメントで起動できません。Mastra/Claude Agent SDK runner は限定された GitHub MCP tools を使い、結果を元 issue/PR の通常コメントとして投稿します。ファイル書き込み・commit・ブランチ作成や inline review comment は未提供です。アーキテクチャ境界と不変条件は `.ael/` の [AEL](https://github.com/0xff-ai/ael) 仕様で検査でき（`AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 check --strict --depth`、詳細は [docs](docs/site/docs/ael.md)）、runner や role workflow からは呼ばれません。`proofs/` の Lean 4 project は、command parser と owner 認可 gate をモデル化して証明し、TypeScript との differential test を持ちます（`cd proofs && nix develop ..#lean -c lake build`、詳細は [docs](docs/site/docs/lean.md)）。証明の対象はモデルで、実装そのものではありません。これも runner や role workflow からは呼ばれず、agent が Lean を操作する連携は未実装です。テスト、型チェック、AEL、Lean、ドキュメントの検査は、PR と `main` への push で `ci.yml` が実行します（[docs](docs/site/docs/ci.md)）。degit によるテンプレート配布は将来の検討事項であり、既存連携としては扱いません。詳細と受け入れ条件は [親 Issue #2](https://github.com/UtakataKyosui/claude-sdk-harness/issues/2) とその子 Issue を参照してください。

## ドキュメント開発

```sh
nix develop # 任意。flake で固定した Node.js を使用
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

概要は [`docs/site/docs/index.mdx`](docs/site/docs/index.mdx) から読めます。
