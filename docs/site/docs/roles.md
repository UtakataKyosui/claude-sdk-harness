---
title: エージェントの役割
description: 設定された role、権限、GitHub tools
---

role 名・model・tools は `.github/agent/src/default-config.ts` に基づきます。使う role、model、effort、往復と費用の上限は Action の入力で変えられます（[入力](architecture.md#入力)）。Action は Mastra/Claude Agent SDK runner を呼び出しますが、書き込み能力は GitHub API tools に限定されています。

| role | 責任 | 利用可能な GitHub tools |
| --- | --- | --- |
| `implementation` | 依頼された変更の提案 | `read_file`, `search_code`, `create_issue`, `create_pull_request` |
| `reviewer` | 変更をレビューし、元 issue/PR に通常コメントを投稿 | `read_file`, `search_code`, `create_issue`, `read_pull_request_changes` (PR のみ) |
| `designer` | 解決策を設計 | `read_file`, `search_code`, `create_issue` |
| `architect` | アーキテクチャを評価 | `read_file`, `search_code`, `create_issue` |
| `maintainer` | 依頼に沿った保守 | `read_file`, `search_code`, `create_issue`, `create_pull_request` |

すべての role は 既定で `claude-sonnet-5-6` と `effort: "medium"` を指定します。model との往復の上限（`max_turns`）は、多くのファイルや差分を読む `reviewer` と `architect` が16回、ほかは12回です。Role は SDK 組み込みではなく、config の role key です。GitHub の権限は role ごとには変わりません。どの role も、呼ぶ側の job が `permissions:` で許可した1つの token を使います。全 role に shell、ローカル file access、file write、branch push、commit tool はありません。PR 作成 tool は既存 branch を使うため、`implementation` が新しい実装 branch を作ってコード変更を提出する機能はありません。`reviewer` は inline review comment を付けず、実行結果を triggering issue/PR の通常の conversation comment に投稿します。

## 権限に応じた tool

Claude に渡す tool は、「その role に許した tool」と「呼ぶ側の job が `permissions:` で許可した権限で使える tool」の両方に入るものだけです。広い権限を渡しても、role の一覧を超えることはありません。

| tool | 必要な権限 |
| --- | --- |
| `read_file`、`search_code` | `contents: read` |
| `read_pull_request_changes` | `pull-requests: read` |
| `create_issue` | `issues: write` |
| `create_pull_request` | `contents: read` と `pull-requests: write` |

`contents: write` で増える tool は、今はありません。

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
- `read_file` は許可された拡張子の小さなテキストファイルだけを default branch から読みます。`search_code` は設定済み repository に限定し、qualifier を拒否して最大10件を返します。
- `read_pull_request_changes` は起動元 PR の変更ファイルと GitHub が提供するパッチを取得します。パッチはファイルごとに最大6,000文字です。
- Issue/PR 作成時は `Agent Generated` label の存在を確認・作成します。Issue create request に label を含め、PR は作成後に label を付けます。PR のラベル付け失敗時は close を試みますが、API の非原子性があるため完全保証ではありません。

Action の最後の step は `always()` で `run-<run-id>-<attempt>.json` の upload を試みます。JSON と step summary は run metadata であり、指示本文や token を記録しません。
