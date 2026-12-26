---
title: アーキテクチャ
description: ハーネスの責任分界、イベント経路、実装範囲
---

ハーネス全体が、リポジトリ直下の `action.yml` で定義した1つの composite action です。使う側のリポジトリは、`issue_comment` で起動するワークフローからこの Action を呼びます。

## コンポーネント

| 層 | 場所 | 責任 |
| --- | --- | --- |
| Action | `action.yml` | 入力と、確認、install、実行、完了の印、記録の保存の各 step |
| 設定 | `agent/src/default-config.ts`、`config.ts` | role ごとの model、effort、往復の上限、tool と skill の既定。Action の入力で上書きする |
| Dispatcher | `agent/src/dispatch.ts`、`protocol.ts` | owner の comment かを確認し、role だけを次の step に渡す |
| Runner | `agent/src/mastra-runner.ts` | event・設定・skill を検証し、Mastra workflow 内で Claude Agent SDK を実行 |
| GitHub API | `agent/src/github-api.ts`、`reactions.ts`、`finish.ts` | API の呼び出しと、起動 comment のリアクション |
| GitHub tools | `agent/src/github-tools.ts` | model に渡す tool。repo read/search、issue/PR 作成、変更の提案 |
| GitHub への書き込み | `agent/src/github-writes.ts` | issue、PR、label、comment の作成 |
| 変更案 | `implement.yml`、`write/action.yml`、`agent/src/proposal.ts`、`write.ts` | 変更案の検査と、別の job での branch と draft PR の作成、その PR への commit の追加（[詳細](implementation-design.md)） |
| 会話 | `agent/src/conversation.ts` | 起動した comment より前の、owner の comment とハーネスの結果を選ぶ。PR の元になった Issue も読む |
| 権限 | `agent/src/permissions.ts` | 呼ぶ側の job が許可した権限を調べ、使える tool を絞る |
| 認証情報 | `agent/src/credentials.ts` | Claude の認証情報を1つに決め、Claude のプロセスに渡す環境変数を作る |
| 失敗理由 | `agent/src/failure.ts` | 公開ログに出してよいエラー文だけを作り、想定外のエラーの詳細を隠す |
| 自分の起動 | `claude-dispatcher.yml` | このリポジトリ自身が Action を呼ぶワークフロー。使う側と同じ形 |
| ドキュメント | `docs/site` | Blume による設計・利用者向け説明 |
| 開発時の検査 | `.ael/`、`proofs/` | AEL の仕様検査と Lean のモデルの証明。実行時には使わない |
| CI | `ci.yml` | PR と `main` への push で、テスト、型、Action の読み込み、AEL、Lean、ドキュメントを検査。Claude と secret は使わない（[詳細](ci.md)） |

## 入力

| 入力 | 内容 | 既定 |
| --- | --- | --- |
| `claude_code_oauth_token` | Claude のサブスクリプションの token。API キーとどちらか1つだけ渡す | なし |
| `anthropic_api_key` | Anthropic の API キー。token とどちらか1つだけ渡す | なし |
| `github_token` | GitHub API に使う token。権限は、呼ぶ側の job が許可した範囲 | その job の `GITHUB_TOKEN` |
| `roles` | この job で動かす role。カンマ区切り | 5つすべて |
| `model` | 全 role で使う model | `claude-sonnet-5-6` |
| `effort` | 全 role で使う effort（`low`、`medium`、`high`、`xhigh`、`max`） | `medium` |
| `max_turns` | 全 role で使う、model との往復の上限。1から100の整数 | `reviewer` と `architect` は 16、ほかは 12 |
| `max_budget_usd` | 1回の run の費用の上限（USD）。0より大きく1000以下 | なし |

`propose_changes` と `protected_paths` は `implement.yml` が使う入力です。直接は渡しません。

設定はワークフローのファイルに書くので、別の設定ファイルはありません。`issue_comment` は既定ブランチの内容で動くため、PR でワークフローを書き換えても、マージするまで効きません。使う側から任意のコード（hooks）や skill を渡すことはできません。

`max_budget_usd` は Claude Agent SDK の `maxBudgetUsd` に渡します。SDK が計算する費用は見積もりで、請求額ではありません。サブスクリプションの token で動かす場合も同じ見積もりで止まり、実際の請求や利用枠の残りとは対応しません。

`roles` に含まれない role を指定した comment には、何もせず正常に終わります。job を2つに分け、role ごとに違う権限を割り当てるための入力です。

## イベントから結果まで

1. 使う側のワークフローが `issue_comment` の `created` で起動します。job の `if` は、他人の comment で job を起動しないためのもので、起動してよいかの最終判断には使いません。
2. Action の最初の step（gate）が、comment の作者が repository owner と一致すること、GitHub App 経由の投稿でないこと、その実行を始めた人（再実行した人）も owner であることを確認します。この完全一致条件では organization-owned repository を通常の個人アカウントの comment から起動できません（[詳細と認証の設計案](dispatcher.md)）。
3. gate は command を解析し、設定済みの role に解決できたときだけ、comment に 👀 を付けて `role=<name>` を step の output に書きます。指示本文は output や shell に渡しません。ここまでは Node.js だけで動き、依存パッケージを入れません。
4. role が決まったときだけ、Action 自身の lockfile から依存パッケージを入れ、runner を起動します。
5. Runner は、結果を投稿できる権限があることと、使える tool を調べます（[権限に応じた tool](roles.md#権限に応じた-tool)）。GitHub API で元の comment と issue/PR を取り直して確かめ、[過去の comment](dispatcher.md#過去の-comment) を読みます。issue/comment text は非信頼データとして prompt に渡します。
6. Action に同梱した `agent/skills/` の pstack の Markdown スキルを毎 run で読み込み、Mastra workflow 内で Claude Agent SDK を実行します。SDK built-in tools は空にし、shell/file access は許可せず、設定済み GitHub MCP tools だけを公開します（[実行経路と検証](runtime.md)）。
7. 最終結果は元 issue/PR に通常の conversation comment として投稿します。
8. 最後に、起動した comment へ 👍（失敗時は 😕）を付け、非機密の metadata を Actions artifact に保存します（[リアクション](dispatcher.md#起動-comment-のリアクション)、[artifact](dispatcher.md#artifact)）。

## Action が読むファイル

GitHub は、呼ばれた版のリポジトリ全体を `github.action_path` に置きます。Action の step はこの場所だけを使います。使う側のリポジトリは checkout せず、必要なファイルは GitHub API で読みます。使う側の `package.json` や `.npmrc` の影響は受けません。

composite action にしているのは、Claude Agent SDK が OS ごとの実行ファイルを含み、1つの JavaScript ファイルにまとめられないためです。

中で使う action は commit SHA で固定しています。`actions.lock` はこのリポジトリのワークフローにだけ効き、使う側の実行には効かないためです。cache は使いません。`issue_comment` の実行は cache を保存できず、install は数秒で終わるためです。

Action だけを置いた job で使ってください。同じ job の前の step は、環境変数や PATH を変えられます。

## Role、tools、権限

設定済み role は `implementation`、`reviewer`、`designer`、`architect`、`maintainer` です。どの role も、呼ぶ側の job が許可した1つの GitHub token を使います。モデルへ渡す tools は、role の設定と、許可された権限の両方に収まるものだけです（[エージェントの役割](roles.md)）。

全 role は eligible text file の read と repository code search、issue 作成を利用できます。`implementation` と `maintainer` は追加で既存 branch から PR を作成できます。他の role に PR 作成は許可されていません。いずれの role にも file write、branch push、commit、inline PR review comment tool はありません。`implement.yml` から動かした implementation は変更案を出せますが、branch と commit を作るのは別の job です（[詳細](implementation-design.md)）。reviewer は差分行への review comment ではなく通常の conversation comment を投稿します。

GitHub API tool は `Agent Generated` label がないときに作成を試し、競合による HTTP 422 後の存在確認を行います。Issue は label を同じ create request に含め、応答で label を確認します。PR は作成後に label を付け、失敗時に close を試みますが、API 非原子性や crash のため label 付与を保証しません（[詳細](dispatcher.md)）。

## 将来の拡張点

Mod は意味・API・権限境界が未合意で、実装していません（[契約の状態](runtime.md)）。Lean は `proofs/` に dispatcher の parser と認可 gate のモデルと証明があり、CI で検証します（[Lean による形式検証](lean.md)）が、Action からは呼ばれず、agent が Lean を操作する連携は未実装です。AEL は開発時と CI で実行する仕様検査として `.ael/` に導入済みです（[AEL による機械検査](ael.md)）が、Action からは呼ばれません。既存の adapter や command を仮定せず、実装前に契約・権限・失敗時の挙動を定義します。進め方と受け入れ条件は [親 Issue #2](https://github.com/UtakataKyosui/claude-sdk-harness/issues/2) の子 Issue に記載しています。
