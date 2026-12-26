---
title: エージェントの役割
description: 設定された role、権限、GitHub tools
---

role 名・model・tools は `agent/src/default-config.ts` に基づきます。使う role、model、effort、往復と費用の上限は Action の入力で変えられます（[入力](architecture.md#入力)）。Action は Mastra/Claude Agent SDK runner を呼び出しますが、書き込み能力は GitHub API tools に限定されています。

| role | 責任 | 利用可能な GitHub tools |
| --- | --- | --- |
| `implementation` | 依頼された変更の提案 | `read_file`, `search_code`, `create_issue`, `create_pull_request`。`implement.yml` では `create_pull_request` の代わりに `propose_changes` |
| `reviewer` | 変更をレビューし、元 issue/PR に通常コメントを投稿 | `read_file`, `search_code`, `create_issue`, `read_pull_request_changes` (PR のみ) |
| `designer` | 解決策を設計 | `read_file`, `search_code`, `create_issue` |
| `architect` | アーキテクチャを評価 | `read_file`, `search_code`, `create_issue` |
| `maintainer` | 依頼に沿った保守 | `read_file`, `search_code`, `create_issue`, `create_pull_request` |

すべての role は 既定で `claude-sonnet-5-6` と `effort: "medium"` を指定します。model との往復の上限（`max_turns`）は、多くのファイルや差分を読む `reviewer` と `architect` が16回、ほかは12回です。Role は SDK 組み込みではなく、config の role key です。GitHub の権限は role ごとには変わりません。どの role も、呼ぶ側の job が `permissions:` で許可した1つの token を使います。全 role に shell、ローカル file access、file write、branch push、commit tool はありません。PR 作成 tool は既存 branch を使います。`implementation` がファイルの変更を提案できるのは、reusable workflow の `implement.yml` から動かした場合だけです。そのときも書き込むのは別の job です（[implementation の書き込み](implementation-design.md)）。`reviewer` は inline review comment を付けず、実行結果を triggering issue/PR の通常の conversation comment に投稿します。

## 権限に応じた tool

Claude に渡す tool は、「その role に許した tool」と「呼ぶ側の job が `permissions:` で許可した権限で使える tool」の両方に入るものだけです。広い権限を渡しても、role の一覧を超えることはありません。

| tool | 必要な権限 |
| --- | --- |
| `read_file`、`search_code` | `contents: read` |
| `read_file` で PR の変更後（`head`）を読む場合 | `contents: read` と `pull-requests: read` |
| `read_pull_request_changes` | `pull-requests: read` |
| `create_issue` | `issues: write` |
| `create_pull_request` | `contents: read` と `pull-requests: write` |
| `propose_changes`（`implement.yml` だけ） | `contents: read` |

Action を使う job に `contents: write` を渡しても、増える tool はありません。

使えない tool があったときは、足りない権限と tool の名前を結果 comment の最後に書きます。結果 comment を投稿できない場合（`issues: write` がない場合）は、理由を run のページに出し、Claude を呼ばずに止まります。

### 権限の調べ方

許可された権限の一覧を実行中に取得する方法は、GitHub のドキュメントでは見つかりませんでした。そこで Claude を呼ぶ前に、必要な権限だけを1つずつ試します。

- 読み取りは、実際に読んで 200 が返れば、許可されていると見なします。public repository では、`permissions:` に書かれていなくても読めることがあります。
- 書き込みは、本文が空の request を送ります。権限があれば内容の誤りとして 422 が、なければ 403 が返ります。どちらの場合も何も作られません。
- どちらとも言えない応答は、許可されていないものとして扱います。

権限がないときに 403 が返ることは、2026年12月26日に GitHub Actions 上で確かめました。権限があるときの 422 は、同じ日に `issues: write` で確かめました。`pull-requests: write` ではまだ確かめていません。

PR の作成には、リポジトリの Actions 設定で「Allow GitHub Actions to create and approve pull requests」を有効にする必要もあります。この設定は事前には調べられず、無効なら `create_pull_request` が失敗します。

## 起動と信頼境界

Action は、`issue_comment` の `created` event でコメント作成者の login が `GITHUB_REPOSITORY_OWNER` と完全一致し、GitHub App 経由の投稿でないことを要求します。run を再実行できるのも owner だけです。通常のユーザーは organization login と一致しないため、現状の条件では organization-owned repository を通常のユーザーコメントから起動できません。issue title/body、comment、repository content は非信頼データとして扱い、role/tool selection を上書きできません。

## スキルと MCP

- `skills.pstack` は毎回読み込まれるスキルの一覧です。既定では [pstack の Claude Code 移植版](https://github.com/michael-denyer/pstack-claude/tree/6ebb13ae532cc41940b4b03a1034cb2bcf981fbb/plugins/pstack/skills) から取り込んだ、コードの読みやすさと検証に関する Markdown スキルを、Action に同梱したファイルとして読み込みます。外部の実装との互換性は仮定しません（[詳細](runtime.md)）。
- 各 role の `effort` は Claude Agent SDK に渡します。
- 既定の MCP 選択は `github` です。実行時に公開するツールは role の `tools` とサーバーの `allowed_tools` の両方に含まれる登録済みツールです。`deny_tools` に含まれるツールは除外します。
- `read_file` は許可された拡張子の小さなテキストファイルだけを読みます。引数 `version` は `default_branch`（既定）か `head` です。`head` は起動元が PR のときだけ使え、その PR の変更後のファイルを読みます（[PR の読み取り](#pr-の読み取り)）。結果には読んだ commit が入ります。`search_code` は設定済み repository に限定し、qualifier を拒否して最大10件を返します。
- `read_pull_request_changes` は起動元 PR の変更ファイルと GitHub が提供するパッチを取得します。パッチは一覧ではファイルごとに最大6,000文字です。続きがあれば `nextOffset` を返し、`path` と `offset` を指定すると1回に最大20,000文字ずつ読めます。GitHub がパッチを返さないファイル（binary、大きすぎる差分、名前だけの変更など）には、その旨を付けます。
- Issue/PR 作成時は `Agent Generated` label の存在を確認・作成します。Issue create request に label を含め、PR は作成後に label を付けます。PR のラベル付け失敗時は close を試みますが、API の非原子性があるため完全保証ではありません。

### PR の読み取り

- **読む commit:** runner が、Claude を呼ぶ前に起動元の PR から head の commit SHA を取得し、その run の間は固定します。Claude は branch や SHA を指定できません。SHA を取得できなければ、差分も `head` も読めず、エラーになります。
- **実行中の push:** `head` は固定した commit を読み続けます。差分の API は常に最新の head を返すので、応答の commit が固定した SHA と違えば、差分を渡さずエラーにします。最新の変更を見るには、もう一度起動します。
- **fork の PR:** base のリポジトリの contents API に head の SHA を渡して読みます。fork のリポジトリは読みに行きません。応答の commit が SHA と一致しなければエラーにし、別の版は返しません。fork の PR で実際に読めるかは未検証です。
- **渡さないファイル:** 名前（変更前の名前を含む）に `token`、`secret`、`credential`、`password`、`.env` を含むファイルは、差分の内容を渡しません。件数とファイル名は Claude に渡します。ファイル名は PR を読める人には見えているもので、名前がないと何を見ていないかを伝えられないためです。
- **結果 comment の注記:** 渡さなかったファイルの件数と名前（最大10件）は、Claude の答えに関係なく、runner が最後に書きます。変更ファイルの一覧を途中までしか読んでいない場合も書きます。パッチの続きを読んだかどうかと、GitHub がパッチを返さなかったファイルは注記しません。

PR の差分とファイルは PR の作成者が書けるので、信頼しないデータとして扱います。

Action の最後の step は `always()` で `run-<run-id>-<attempt>.json` の upload を試みます。JSON と step summary は run metadata であり、指示本文や token を記録しません。
