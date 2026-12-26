# claude-sdk-harness

GitHub の issue や PR に comment すると、指定した役割の Claude が答える GitHub Action です。起動できるのは、リポジトリの所有者だけです。

```yaml
- uses: UtakataKyosui/claude-sdk-harness@v1
  with:
    anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
```

```text
@claude --role reviewer このissueの内容を1行でまとめて。
```

`v1` はまだ公開していません。ワークフロー全体と必要な権限は[導入と配布](docs/site/docs/distribution.md)にあります。このリポジトリは、Claude Agent SDK を使ったハーネスの設計と運用のドキュメントも含みます。実装済みの機能と今後の設計案は区別して書いています。

## 未検証のこと

テスト、型チェック、仕様の検査は通っていますが、実際の GitHub Actions では次の点をまだ確かめていません。

- **起動から完了まで:** 依存パッケージの導入、Claude の実行、結果の投稿、👀・👍・😕 の印、ログの保存。実際の Actions で確かめたのは、Action が読み込まれ、対象外の event で終わるところまでです。
- **ほかのリポジトリからの呼び出し:** `uses: UtakataKyosui/claude-sdk-harness@<commit SHA>` での実行。
- **権限の判定:** 許可されていない権限を見分けることは確かめました。許可されている権限を正しく見分けることは確かめていません。判定が外れると、`issues: write` を許可していても 😕 が付いて止まるか、使えるはずの道具が減ります。
- **API キーでの実行:** `anthropic_api_key` を渡した場合の動作。
- **PR への comment で `pull-requests: write` だけを許可した場合:** 結果を投稿できるかどうか。手順どおりに `issues: write` を許可してください。
- **所有者以外による再実行の拒否:** 別のアカウントでの再実行。

うまく動かないときは、[Issue](https://github.com/UtakataKyosui/claude-sdk-harness/issues/new) で知らせてください。Actions のログのエラー、ワークフローの `permissions:` と `with:`、使った comment があると原因を調べやすくなります。token や API キーの値は書かないでください。

## ドキュメント

ドキュメントサイトは [Blume](https://useblume.dev/) で構築しています。Node.js 22.19 以上が必要です。

```sh
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

サイトを検証するには `corepack pnpm --dir docs/site build` と `corepack pnpm --dir docs/site run doctor` を実行します。

## Nix 開発環境

`flake.nix` と `flake.lock` は開発シェル用の Node.js 環境を固定します。Nix がインストール済みなら `nix develop` で入れます。`proofs/` の検査に使う Lean 4 は、別のシェル `nix develop .#lean` に分けています。Nix がない環境では Node.js 22.19 以上、Corepack、pnpm 9.15.4 を使ってください。プロジェクト独自の Nix binary cache はありません。Nix の substituter（標準では `cache.nixos.org`）は利用者の Nix 設定に依存します。GitHub Actions では、CI の Lean の検査だけが Nix を使います。lock の更新手順と validation コマンドは [`docs/site/docs/nix.md`](docs/site/docs/nix.md) に記載しています。

## 状態と責任範囲

ハーネス全体が、リポジトリ直下の `action.yml` で定義した1つの Action です。コードは非公開パッケージ `.github/agent` にあり、役割、model、effort は Action の入力で渡します。Claude が使える道具は、呼ぶ側の job が `permissions:` で許可した範囲に合わせて減ります（[構成と入力](docs/site/docs/architecture.md)）。実行入口は owner-authored issue comment のみで、GitHub App が owner の名前で投稿した comment と、owner 以外による再実行は拒否します。現行の owner-login 完全一致条件では organization-owned repository を通常の個人コメントで起動できません。Mastra/Claude Agent SDK runner は限定された GitHub MCP tools を使い、結果を元 issue/PR の通常コメントとして投稿します。ファイル書き込み・commit・ブランチ作成や inline review comment は未提供です。アーキテクチャ境界と不変条件は `.ael/` の [AEL](https://github.com/0xff-ai/ael) 仕様で検査でき（`AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 check --strict --depth`、詳細は [docs](docs/site/docs/ael.md)）、Action からは呼ばれません。`proofs/` の Lean 4 project は、command parser と owner 認可 gate をモデル化して証明し、TypeScript との differential test を持ちます（`cd proofs && nix develop ..#lean -c lake build`、詳細は [docs](docs/site/docs/lean.md)）。証明の対象はモデルで、実装そのものではありません。これも Action からは呼ばれず、agent が Lean を操作する連携は未実装です。テスト、型チェック、AEL、Lean、ドキュメントの検査は、PR と `main` への push で `ci.yml` が実行します（[docs](docs/site/docs/ci.md)）。詳細と受け入れ条件は [親 Issue #2](https://github.com/UtakataKyosui/claude-sdk-harness/issues/2) とその子 Issue を参照してください。

## ドキュメント開発

```sh
nix develop # 任意。flake で固定した Node.js を使用
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

概要は [`docs/site/docs/index.mdx`](docs/site/docs/index.mdx) から読めます。
