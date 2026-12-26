---
title: Skill・MCP・Mod の実行契約
description: Mastra runner が Skill と MCP を実行へ渡す経路、allowlist の一致条件、Mod の契約（未合意・未実装）
---

このページは `agent/src/mastra-runner.ts` の実際の動作と、まだ合意されていない Mod の契約を分けて記述します。Mod は実装されておらず、統合済みの機能としては扱いません。

## 実行経路

`runHarness()` は次の順に Skill と MCP の設定を実行へ渡します。

1. `loadConfig()` が、同梱の既定の設定に Action の入力（`roles`、`model`、`effort`、`max_turns`、`max_budget_usd`）を反映し、`validateConfig()` で検証します。
2. コメントの `--stack` と `--mcp` を `resolveSelections()` で設定済みの値に解決します。未設定の値はここで失敗し、SDK は呼ばれません。
3. `loadConversation()` が、同じ issue/PR と、PR の元になった Issue の過去の comment から渡すものを選びます（[過去の comment](dispatcher.md#過去の-comment)）。取得に失敗すると、SDK を呼ばずに止まります。
4. `loadPinnedSkills()` が Skill の Markdown を読み込み、system prompt の末尾に連結します。
5. 起動元が PR なら、`pullRequestHead()` で head の commit SHA を取得して固定します。`createGitHubTools()` が定義するツールから `selectExposedTools()` が role と MCP の設定に合うものを選び、`probeJobPermissions()` の結果で job の権限に合うものに絞ります。その集合で `createSdkMcpServer()` を作ります。
6. Mastra workflow の step（`claude-agent-execution`）の中で Claude Agent SDK の `query()` を呼びます。このとき `tools: []`、`settingSources: []`、`strictMcpConfig: true` を指定し、`allowedTools` は公開したツール名に `mcp__github__` を付けたものだけです。
7. 結果を issue/PR のコメントに投稿し、非機密 metadata を artifact と step summary に記録します。往復か費用の上限で止まったときは、途中の文章を「未完了」として投稿し、run は失敗にします（[失敗理由の表示](dispatcher.md#失敗理由の表示)）。

`src/mastra-execution.test.ts` は model と network を mock し、設定から `query()` の引数（model、effort、往復と費用の上限、system prompt、MCP server、`allowedTools`）までを検証します。実際の API は呼びません。

## MCP allowlist の一致条件

公開されるツールは、次の条件をすべて満たすものです。

- role の `tools` に含まれる。
- MCP の `allowed_tools` に含まれ、`deny_tools` に含まれない。
- `read_pull_request_changes` は、起動元が pull request の場合のみ。
- 呼ぶ側の job が、そのツールに必要な権限を許可している（[権限に応じた tool](roles.md#権限に応じた-tool)）。

テストは次を確認します。

- 設定の `mcps.github.allowed_tools` と、tool 名の定数 `githubToolNames` が、`createGitHubTools()` が定義するツール名の集合と一致する。
- 全 role の `tools` が `allowed_tools` に含まれる。
- 全 role と、issue・pull request の両方の起動元で、`query()` に渡る `allowedTools` と MCP server に登録されたツール名が、設定から計算した期待値と一致する。

## Skill の読み込み

Skill は Action に同梱した固定のファイル `agent/skills/<name>/SKILL.md` だけから読み込みます。使う側のリポジトリにある skill は読みません。

- `<name>` は設定で宣言された識別子（`^[a-z0-9][a-z0-9-]{0,62}$`）に限ります。パス区切りや `..` を含む名前は設定の検証で拒否されます。
- 解決後の実パスが `agent/skills/<name>/SKILL.md` と完全に一致しない場合（symlink を含む）は拒否します。
- 設定にあってもディレクトリに存在しない Skill は拒否します。未設定の stack も拒否します。
- 読み込むのは Markdown の本文そのものです。外部 plugin の manifest、hook、frontmatter の意味は解釈せず、外部の実装との互換性は仮定しません。

同梱の pstack 由来の Markdown はこのリポジトリのファイルとして管理します（ライセンスは `agent/skills/LICENSE-pstack`）。

## Mod の契約（未合意・未実装）

現時点で Mod は次の状態です。

- 設定、型定義、runner のいずれにも Mod の項目や読み込み処理はありません。
- 以下の各項目は合意されていません。合意されるまで、Mod を実装済み・統合済みと記述しません。

| 項目 | 状態 |
| --- | --- |
| 意味（Mod が何を指すか） | TBD。合意が必要 |
| API（入力、出力、呼び出し時点、失敗時の扱い） | TBD。合意が必要 |
| 権限境界（読み書きできる対象、ネットワーク、secret の扱い） | TBD。合意が必要 |

合意の対象は、少なくとも次のとおりです。

- Mod が Skill や MCP のツールとは別の概念として必要な理由と、その定義。
- Mod が runner のどの時点で、どの入力を受け取り、何を返せるか。
- Mod が持てる権限の上限。既存の role の `tools` と MCP の `allowed_tools` による制限を、どう維持するか。
- Mod の追加や変更を、owner の承認なしに行えないようにする方法。

これらが決まるまで、実装・設定項目・テストは追加しません。
