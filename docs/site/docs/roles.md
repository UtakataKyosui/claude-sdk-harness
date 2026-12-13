---
title: エージェントの役割
description: 設定された role、権限、GitHub tools
---

# エージェントの役割

role 名・workflow・model・tools はルートの `agent.config.ts` と `.github/workflows` に基づきます。Role workflow は Mastra/Claude Agent SDK runner を呼び出しますが、書き込み能力は GitHub API tools に限定されています。

| role | 責任 | 利用可能な GitHub tools | workflow permissions |
| --- | --- | --- | --- |
| `implementation` | 依頼された変更の提案 | `read_file`, `search_code`, `create_issue`, `create_pull_request` | `contents`: read; `issues`, `pull-requests`: write |
| `reviewer` | 変更をレビューし、元 issue/PR に通常コメントを投稿 | `read_file`, `search_code`, `create_issue`, `read_pull_request_changes` (PR のみ) | `contents`: read; `issues`, `pull-requests`: write |
| `designer` | 解決策を設計 | `read_file`, `search_code`, `create_issue` | `contents`: read; `issues`, `pull-requests`: write |
| `architect` | アーキテクチャを評価 | `read_file`, `search_code`, `create_issue` | `contents`: read; `issues`, `pull-requests`: write |
| `maintainer` | 依頼に沿った保守 | `read_file`, `search_code`, `create_issue`, `create_pull_request` | `contents`: read; `issues`, `pull-requests`: write |

すべての role は 既定で `claude-sonnet-4-6` と `effort: "medium"` を指定します。Role は SDK 組み込みではなく、config の role key です。全 role に shell、ローカル file access、file write、branch push、commit tool はありません。PR 作成 tool は既存 branch を使うため、`implementation` が新しい実装 branch を作ってコード変更を提出する機能はありません。`reviewer` は inline review comment を付けず、実行結果を triggering issue/PR の通常の conversation comment に投稿します。

## 起動と信頼境界

Dispatcher と role workflows は、`issue_comment` の `created` event でコメント作成者の login が `GITHUB_REPOSITORY_OWNER` と完全一致することを要求します。通常のユーザーは organization login と一致しないため、現状の条件では organization-owned repository を通常のユーザーコメントから起動できません。手動 `workflow_dispatch` もありません。issue title/body、comment、repository content は非信頼データとして扱い、role/tool selection を上書きできません。

## スキルと MCP

- `skills.pstack` は毎回読み込まれるスキルの一覧です。既定では [pstack の Claude Code 移植版](https://github.com/michael-denyer/pstack-claude/tree/6ebb13ae532cc41940b4b03a1034cb2bcf981fbb/plugins/pstack/skills) から、コードの読みやすさと検証に関する Markdown スキルを読み込みます。
- 各 role の `effort` は Claude Agent SDK に渡します。SDK のコールバックは `hooks` で設定できます。
- 既定の MCP 選択は `github` です。実行時に公開するツールは role の `tools` とサーバーの `allowed_tools` の両方に含まれる登録済みツールです。`deny_tools` に含まれるツールは除外します。
- `read_file` は許可された拡張子の小さなテキストファイルだけを default branch から読みます。`search_code` は設定済み repository に限定し、qualifier を拒否して最大10件を返します。
- `read_pull_request_changes` は起動元 PR の変更ファイルと GitHub が提供するパッチを取得します。パッチはファイルごとに最大6,000文字です。
- Issue/PR 作成時は `Agent Generated` label の存在を確認・作成します。Issue create request に label を含めて応答で確認し、PR は作成後に label を付けます。PR のラベル付け失敗時は close を試みますが、API の非原子性があるため保証ではありません。詳細は [Dispatcher、認証、label、artifact](dispatcher.md) を参照してください。

Role workflow の job が開始された場合、`always()` で `.github/agent/artifacts/run-<run-id>-<attempt>.json` の upload を試みます。JSON と step summary は run metadata であり、指示本文や token を記録しません。検証の前に失敗した run ではファイルがなく、upload は warning になります。
