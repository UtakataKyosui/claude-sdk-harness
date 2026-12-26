---
title: アーキテクチャ
description: ハーネスの責任分界、イベント経路、実装範囲
---

# アーキテクチャ

## コンポーネント

| 層 | 場所 | 責任 |
| --- | --- | --- |
| 設定 | ルート `agent.config.ts` | role と effort、skills、hooks、MCP の許可・拒否リスト |
| Dispatcher | `.github/agent/src/dispatch.ts`、`protocol.ts` | owner-authored issue comment を検証し、role だけを workflow output に選択 |
| Runner | `.github/agent/src/mastra-runner.ts` | event・設定・skill を検証し、Mastra workflow 内で Claude Agent SDK を実行 |
| GitHub tools | `.github/agent/src/github-tools.ts` | repo read/search、issue/PR 作成、結果 comment、起動 comment のリアクション |
| 失敗理由 | `.github/agent/src/failure.ts` | 公開ログに出してよいエラー文だけを作り、想定外のエラーの詳細を隠す |
| 起動 | `claude-dispatcher.yml` と5つの `claude-role-*.yml` | dispatcher から role の reusable workflow を呼ぶ |
| ドキュメント | `docs/site` | Blume による設計・利用者向け説明 |
| 開発時の検査 | `.ael/`、`proofs/` | AEL の仕様検査と Lean のモデルの証明。実行時には使わない |
| CI | `ci.yml` | PR と `main` への push で、テスト、型、AEL、Lean、ドキュメントを検査。Claude と secret は使わない（[詳細](ci.md)） |

## イベントから結果まで

1. `claude-dispatcher.yml` は `issue_comment` の `created` のみで起動し、コメント作成者が `github.repository_owner` と一致し、GitHub App 経由の投稿でないこと、その実行を始めた人（再実行した人）も owner であることを、workflow と dispatcher の両方で確認します。この完全一致条件では organization-owned repository を通常の個人アカウントのコメントから起動できません（[詳細と認証の設計案](dispatcher.md)）。
2. Dispatcher は repository owner/name、event action、comment を検証し、コマンドが設定済み role に解決された場合だけ `role=<name>` を `GITHUB_OUTPUT` に書きます。指示本文を output や shell expression に入れません。この段階は Node.js だけで動き、依存パッケージを入れません。
3. Workflow は選択した role の `workflow_call` を呼び、同じ issue-comment event を渡します。各 reusable workflow は固定の `AGENT_ROLE`、GitHub event/repository 情報、`GITHUB_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN` を runner に渡します。
4. Runner は `GITHUB_WORKSPACE` またはソース位置から repository root を求めます。ルート `agent.config.ts` を読み込み、存在しない場合は bundled default config を使います。GitHub API で元 comment と issue/PR を再確認し、issue/comment text は非信頼データとして prompt に渡します。
5. リポジトリ内の `.github/agent/skills/` にある pstack の Markdown スキルを毎 run で読み込み、Mastra workflow 内で Claude Agent SDK を実行します。SDK built-in tools は空にし、shell/file access は許可せず、設定済み GitHub MCP tools だけを公開します（[実行経路と検証](runtime.md)）。
6. 最終結果は元 issue/PR に通常の conversation comment として投稿します。起動した comment には、開始時に 👀、終了時に 👍（失敗時は 😕）を付けます（[詳細](dispatcher.md#起動-comment-のリアクション)）。非機密 metadata は `.github/agent/artifacts/run-<run-id>-<attempt>.json` と step summary に保存し、role workflow は job が開始された場合に `always()` で Actions artifact upload を試みます。検証の前に失敗した run ではファイルがなく、upload は warning になります（[詳細](dispatcher.md#artifact)）。

Dispatcher workflow の入口は `issue_comment` のみ、role workflows は `workflow_call` のみです。手動 `workflow_dispatch` は提供していません。

## Role、tools、権限

設定済み role は `implementation`、`reviewer`、`designer`、`architect`、`maintainer` で、すべて 既定で `claude-sonnet-5-6` と `effort: "medium"` を指定します。Dispatcher の判定 job は `contents: read`。Reviewer workflow は `contents: read`、`issues: write`、`pull-requests: write`、他の4 role はこれら3 permission の write を宣言します。実際にモデルへ渡す tools は role config によってさらに制限されます。

全 role は eligible text file の read と repository code search、issue 作成を利用できます。`implementation` と `maintainer` は追加で既存 branch から PR を作成できます。他の role に PR 作成は許可されていません。いずれの role にも file write、branch push、commit、inline PR review comment tool はありません。そのため implementation も新しいコード変更を branch に作成して提出できず、reviewer は差分行への review comment ではなく通常の conversation comment を投稿します。

GitHub API tool は `Agent Generated` label がないときに作成を試し、競合による HTTP 422 後の存在確認を行います。Issue は label を同じ create request に含め、応答で label を確認します。PR は作成後に label を付け、失敗時に close を試みますが、API 非原子性や crash のため label 付与を保証しません（[詳細](dispatcher.md)）。Role workflow は Node.js `24.11.1` と Corepack/pnpm `9.15.4` を使い、pnpm store を GitHub Actions cache に保存します。これは Nix binary cache とは別です。

## 将来の拡張点

Mod は意味・API・権限境界が未合意で、実装していません（[契約の状態](runtime.md)）。degit によるテンプレート配布は計画上の検討対象で、現在の設定・workflow にその接続はありません。Lean は `proofs/` に dispatcher の parser と認可 gate のモデルと証明があり、CI で検証します（[Lean による形式検証](lean.md)）が、runner や role workflow からは呼ばれず、agent が Lean を操作する連携は未実装です。AEL は開発時と CI で実行する仕様検査として `.ael/` に導入済みです（[AEL による機械検査](ael.md)）が、runner や role workflow からは呼ばれません。既存の adapter や command を仮定せず、実装前に契約・権限・失敗時の挙動を定義します。進め方と受け入れ条件は [親 Issue #2](https://github.com/UtakataKyosui/claude-sdk-harness/issues/2) の子 Issue に記載しています。
