---
title: エージェントの役割
description: 設定された role、権限、GitHub tools
---

# エージェントの役割

role 名・workflow・model・tools はルートの `agent.config.ts` と `.github/workflows` に基づきます。Role workflow は Mastra/Claude Agent SDK runner を呼び出しますが、書き込み能力は GitHub API tools に限定されています。

| role | 責任 | 利用可能な GitHub tools | workflow permissions |
| --- | --- | --- | --- |
| `implementation` | 依頼された変更の提案 | `read_file`, `search_code`, `create_issue`, `create_pull_request` | `contents`, `issues`, `pull-requests`: write |
| `reviewer` | 変更をレビューし、元 issue/PR に通常コメントを投稿 | `read_file`, `search_code`, `create_issue` | `contents`: read; `issues`, `pull-requests`: write |
| `designer` | 解決策を設計 | `read_file`, `search_code`, `create_issue` | `contents`, `issues`, `pull-requests`: write |
| `architect` | アーキテクチャを評価 | `read_file`, `search_code`, `create_issue` | `contents`, `issues`, `pull-requests`: write |
| `maintainer` | 依頼に沿った保守 | `read_file`, `search_code`, `create_issue`, `create_pull_request` | `contents`, `issues`, `pull-requests`: write |

すべての role は `claude-sonnet-4-5` を指定します。Role は SDK 組み込みではなく、config の role key です。全 role に shell、ローカル file access、file write、branch push、commit tool はありません。PR 作成 tool は既存 branch を使うため、`implementation` が新しい実装 branch を作ってコード変更を提出する機能はありません。`reviewer` は inline review comment を付けず、実行結果を triggering issue/PR の通常の conversation comment に投稿します。

## 起動と信頼境界

Dispatcher と role workflows は、`issue_comment` の `created` event でコメント作成者の login が `GITHUB_REPOSITORY_OWNER` と完全一致することを要求します。通常のユーザーは organization login と一致しないため、現状の条件では organization-owned repository を通常のユーザーコメントから起動できません。手動 `workflow_dispatch` もありません。issue title/body、comment、repository content は非信頼データとして扱い、role/tool selection を上書きできません。

## 共通 stack と MCP

- `pstack` stack はバージョン `1.0.0` と `.github/agent/skills/pstack/SKILL.md` を設定します。Runner は repository-owned `pstack-harness@1.0.0` skill を毎 run で読み込みます。外部 pstack upstream との互換性は主張しません。
- `github` MCP allowlist は `read_file`、`search_code`、`create_issue`、`create_pull_request` です。どの tools が実際に使えるかは各 role の `tools` でも制限されます。
- `read_file` は許可された拡張子の小さなテキストファイルだけを default branch から読みます。`search_code` は設定済み repository に限定し、qualifier を拒否して最大10件を返します。
- Issue/PR 作成時は `Agent Generated` label の存在を確認・作成します。Issue create request に label を含め、PR は作成後に label を付けます。PR のラベル付け失敗時は close を試みますが、API の非原子性があるため完全保証ではありません。

Workflow step は `always()` で `.github/agent/artifacts/run-<run-id>-<attempt>.json` の upload を試みます。JSON と step summary は run metadata であり、指示本文や token を記録しません。
