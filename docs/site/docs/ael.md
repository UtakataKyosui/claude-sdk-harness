---
title: AEL による機械検査
description: AEL（Agentic Engineering Language）で .ael/ の仕様を検査する方法、検査できる範囲と、検査しない範囲
---

## 状態

このリポジトリは [AEL](https://github.com/0xff-ai/ael)（Agentic Engineering Language、サイトは ael.sh）の仕様を `.ael/` に持ち、`ael check` で検査できます。`ael.sh` は AEL のサイトのドメイン名です。

[Issue #6](https://github.com/UtakataKyosui/claude-sdk-harness/issues/6) は、当初 `ael.sh` という名前の shell script を想定して、CLI 契約と実装後のテストを受け入れ条件にしています。このリポジトリに `ael.sh` という script はありません。ここで導入したのは既存の `ael` CLI による仕様検査で、Issue #6 の script に関する条件は満たしていません。

AEL は開発時の検査ツールです。Action からは呼ばれず、実行時には連携しません。検査は手元のコマンドと [CI](ci.md) で実行します。hook には組み込んでいません。

## AEL とは

AEL は KCL で書いた仕様（`.ael/`）を、コードの構文木に結び付けて検査するツールです。AEL の README によれば `ael check` は LLM を呼ばずに、境界、アンカー、検証テストの存在、ロックを仕様とコードの間で照合します。仕様はコンポーネント、禁止する依存（`forbids`）、不変条件、設計判断（rejected alternatives を含む）で構成します。

## 実行方法

リポジトリルートで、バージョンを固定して実行します。グローバルインストールや `ael setup`、`ael hook install` は使いません。

```sh
AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 check --strict --depth
```

- 対応は macOS と Linux です。初回は npm から取得します。
- `AEL_NO_DAEMON=1` は worktree ごとの常駐 server を起こさず、同じプロセスで実行します。
- 終了コードは 0 が成功、1 が検査失敗です（`--help` による）。`--strict` は警告も失敗にします。
- 失敗時の出力は、違反した境界、関係する decision、直し方を示します。

仕様やロックを変えたときだけ、次を使います。

```sh
AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 lock
AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 reconcile
AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 contract agent/src/dispatch.ts
```

`reconcile` は仕様とコード上の実際の import を比較します。`contract <file>` はそのファイルの所有者、禁止 import、不変条件、編集後に走らせるテストを表示します。

## `.ael/` の構成

| ファイル | 役割 |
| --- | --- |
| `.ael/kcl.mod` | パッケージ名、生成物（`.gen/`、git 管理外）への依存、検査から外すファイル |
| `.ael/system.k` | 全仕様。コンポーネント、operation、不変条件、assumption、decision、`impl.Bind` |
| `.ael/ael.lock` | 束縛した symbol の signature とテストの識別を固定する。`ael lock` が書く |

### コンポーネントと依存

| コンポーネント | 所有するファイル |
| --- | --- |
| `types` | `agent/src/types.ts` |
| `failure` | `src/failure.ts`（公開ログに出してよいエラー） |
| `github_api` | `src/github-api.ts`、`src/reactions.ts` |
| `job_permissions` | `src/permissions.ts` |
| `conversation` | `src/conversation.ts` |
| `credentials` | `src/credentials.ts` |
| `github_tools` | `src/github-tools.ts`、`src/generate-mcp-types.ts` |
| `github_writes` | `src/github-writes.ts` |
| `proposal` | `src/proposal.ts` |
| `writer` | `src/write.ts`、`agent/write.ts` |
| `config` | `src/config.ts`、`src/default-config.ts` |
| `protocol` | `src/protocol.ts` |
| `dispatcher` | `src/dispatch.ts`、`src/finish.ts` と、`agent` 直下の同名の entrypoint |
| `runner` | `src/mastra-runner.ts`、`agent/mastra-runner.ts` |
| `reviewer_eval` | `agent/eval/*.ts`。評価の事例（`eval/cases/`）は見本のコードなので、`.ael/kcl.mod` の `ignore` で検査から外す |
| `workflows` | `action.yml`、`write/action.yml`、`.github/workflows/*.yml`、`.github/dependabot.yml`（全文ファイルの anchor のみ。所有はしない） |

宣言した `uses` は現在の import と一致します（`ael reconcile` で divergence 0、absence 0）。主な禁止境界は次のとおりです。

- `protocol` は `runner`、`github_tools`、`dispatcher`、`config` を import してはいけません。
- `dispatcher` と、それが読む `config` は、`runner` と `github_tools` を import してはいけません。どちらも Claude Agent SDK を読み込みますが、dispatcher は依存パッケージを入れる前に動くためです。
- `github_tools` は、上位のコンポーネントと `config` へ向かう import を禁止します。
- `writer` は `runner` と `github_tools` を import してはいけません。書き込める job で Claude Agent SDK を動かさないためです。
- `github_api` は `failure` だけに依存します。`credentials` は `github_api` を import できません。
- `types` はどのコンポーネントにも依存しません。
- `failure` は SDK の型だけを使い、どのコンポーネントにも依存しません。

意図的な違反で検査が失敗することを確認済みです。`protocol.ts` に `mastra-runner.js`、`dispatch.ts` に `github-tools.js` の import を一時的に足すと、いずれも `arch/forbidden-dep` で失敗します（確認後に元へ戻しました）。

### 不変条件とテストの束縛

各不変条件は、既存のテストに `verified_by` で束縛しています。

| 不変条件 | 内容 | 束縛したテスト |
| --- | --- | --- |
| `owner_gate` | `created` の issue comment で、作者 login が repository owner と完全一致し、GitHub App 経由の投稿でなく、その実行を始めた人も owner であるときだけ role を選べる。runner は model を呼ぶ前に API で再確認する | `protocol.test.ts`、`workflows.test.ts`、`mastra-execution.test.ts` |
| `strict_command_grammar` | 未知・重複・値なしの option、空や重複の MCP、識別子でない値を parser が拒否する | `protocol.test.ts` |
| `dispatch_output_is_role_only` | `GITHUB_OUTPUT` には固定 role の1行だけを書く。Action と workflow の `run:` で式や非信頼テキストを展開しない | `protocol.test.ts`、`workflows.test.ts` |
| `configured_selections_only` | 設定にない stack や MCP、不正な Action の入力は、出力なしで失敗する | `protocol.test.ts`、`config.test.ts` |
| `gate_needs_no_packages` | dispatcher は Node.js だけで動き、comment の確認が済むまで依存パッケージを入れない | `gate-entry.test.ts`、`workflows.test.ts` |
| `mcp_allowlist_matches_defined_tools` | 設定の tool 名は github MCP server の定義と一致し、role と server の両方が許可した tool だけを公開する | `config.test.ts`、`mastra-execution.test.ts`、`github-tools.test.ts` |
| `pinned_repo_owned_skills` | skill は `agent/skills/<name>/SKILL.md` からだけ読み、symlink と範囲外の path を拒否する | `config.test.ts`、`mastra-runner.test.ts` |
| `action_uses_only_its_own_files` | Action は自身の場所のファイルだけを使い、使う側の workspace と cache を読まない。中の action は commit で固定し、Claude の認証情報は agent の step だけに渡す | `workflows.test.ts`、`config.test.ts` |
| `tools_fit_role_and_job_permissions` | 渡す tool は、role の上限と、許可された権限の両方に収まる。応答が不明な権限は、ないものとして扱う | `permissions.test.ts`、`mastra-execution.test.ts` |
| `earlier_comments_are_selected` | 過去の comment は、起動した issue か PR と、確かめた元の Issue から、編集されていない owner の comment と、作者と印を確かめたハーネスの結果だけを渡す | `conversation.test.ts`、`github-tools.test.ts`、`mastra-execution.test.ts` |
| `one_claude_credential` | Claude の認証情報はちょうど1つで、Claude のプロセスにはそれだけを渡す | `mastra-execution.test.ts`、`reactions.test.ts` |
| `own_workflow_permissions` | `claude-dispatcher.yml` の job は `contents: read`、`issues: write`、`pull-requests: write` だけを持ち、Action だけを動かす | `workflows.test.ts` |
| `writing_job_is_separate` | `implement.yml` で `contents: write` を持つのは2つ目の job だけ。その job は Node.js だけで動き、Claude の認証情報を受け取らず、comment を確かめ直す | `workflows.test.ts`、`gate-entry.test.ts`、`proposal.test.ts`、`mastra-execution.test.ts` |
| `only_own_claude_branches` | 作るのは新しい `claude/` ブランチと既定ブランチ宛ての draft PR だけ。進めるのは、この job が作った draft PR のブランチだけで、強制しない。消すのは自分の commit を指すブランチだけ | `proposal.test.ts` |
| `proposal_is_checked_as_a_whole` | 変更案は両方の job が同じ規則で検査し、違反が1つでもあれば変更を何も書かない | `proposal.test.ts`、`workflows.test.ts` |
| `trigger_marks_never_decide_the_run` | 起動した comment へのリアクションは owner の条件を通った後だけに付け、付けられなくても run の結果とエラーを変えない | `reactions.test.ts` |
| `ci_is_unprivileged` | agent の workflow、`implement.yml`、`dependabot-auto-merge.yml` を除く workflow は `pull_request` と `push` だけで起動し、`contents: read` だけを持ち、secret、git の認証情報、Actions の cache を使わない | `workflows.test.ts` |
| `auto_merge_is_limited` | 自動マージは Dependabot の npm の更新のうち、脆弱性の修正（待機なし）と、名前で指定したパッケージの minor と patch（待機あり）だけを対象にし、PR のコードを実行せず、必須 check を待つ予約だけを行う | `workflows.test.ts` |
| `issue_label_confirmed` | issue の create request に label を含め、応答で確認する | `github-tools.test.ts` |
| `pr_label_failure_reported` | PR の label 付与に失敗したら close を試み、失敗を必ず返す（atomic ではない） | `github-tools.test.ts` |
| `run_metadata_excludes_sensitive_text` | メタデータに prompt と model 出力を含めず、既知の秘密を伏せる | `mastra-runner.test.ts`、`mastra-execution.test.ts` |
| `published_failure_reasons_are_safe` | 公開ログと step summary の失敗理由は `HarnessError` の文面だけから作り、SDK や想定外のエラー文を出さない | `mastra-runner.test.ts`、`mastra-execution.test.ts` |

### 設計判断

`owner_exact_match_gate`、`label_in_issue_request_pr_best_effort_close`、`pinned_repo_owned_skills_only` の3件を記録しています。`rejected_alternatives` は、[Dispatcher のページ](dispatcher.md)など既存の記述に根拠があるものだけです。`author_association` 単独と team 所属は、そこに記録された理由で却下として残しています。team 所属は未実装の設計案に基づくため、実測では確認していません。

## 検査結果

`2026-12-26` に `@0xff-ai/ael@0.2.0` で実行した出力です。

```text
$ AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 check --strict --depth
ael check: 49 entities | 0 active changes | 0 errors, 0 warnings
coverage:  100/100 public source symbols covered by component ownership or explicit anchors (100%)
verified by: 96/96 anchors resolved (not executed; run your test suite)
```

## 検査しないこと

- **テストの合否。** `verified_by` は、束縛したテストが存在し、変更されていないことだけを確認します。実行しません。テストは別に `pnpm --dir agent test` で実行します。
- **workflow の YAML の中身。** AEL は YAML を構文解析しません。`workflows` コンポーネントはファイル全体への anchor だけを持ち、`ael contract` は各 `.yml` を「所有者なし」と表示します。owner 条件や permission の検査は `workflows.test.ts` だけが担います。
- **間接的な依存。** `forbids` は直接の import だけを検出します。dispatcher が外部パッケージに間接的にも依存しないことは、`gate-entry.test.ts` が `node_modules` のない場所で実際に動かして確かめます。
- **ランタイム固有のテスト。** `mastra-execution.test.ts` のうち、role ごとに title を組み立てるテスト（`tools exposed at runtime match ...`）は AEL が索引化できず、束縛していません。tool 名の一致は同じファイルの別のテストで束縛しています。
- **ドキュメントと skill の Markdown。** `docs/**` は AEL の既定で検査対象外です。`agent/skills` の Markdown はソースとして解析されません。
- **設定値のモデル化。** 設定値（role ごとの tool など）を `Config` として表していません。
- **実行時の連携。** AEL は Action から呼ばれません。

## 仕様を変えるとき

- 束縛した symbol の signature や、束縛したテストを編集すると、`ael lock` をするまで `drift/signature-changed` または `drift/verifier-modified` で失敗します。意図した変更なら `ael lock` が表示する差分を確認して、`.ael/ael.lock` もコミットします。
- 新しい `.ts` ファイルは所有者がないと `bind/unowned-file` で失敗します。どのコンポーネントに属するかを `.ael/system.k` に追加します。
- `.ael/` をコミットした後は、`.ael/` の変更が base と異なるため、`check` は `--yes` で受け入れるまで終了コード 3（`model/readonly-spec`）になります。受け入れは仕様変更だけを受け入れ、他の規則は引き続き適用されます。レビューで確認してください。

## CI と hook

`ci.yml` が PR と `main` への push で `ael check --yes --strict --depth` を実行し、仕様の差分を step summary に出します（[CI](ci.md)）。hook は追加していません。AEL の CI gate の例は `npx -y @0xff-ai/ael@0.2.0 doc workflow` で読めます。

## 参照

- AEL: <https://github.com/0xff-ai/ael>
- 実例: <https://github.com/0xff-ai/ael-examples>
- 同梱の手順は `npx -y @0xff-ai/ael@0.2.0 doc authoring` と `doc onboarding` で読めます。
