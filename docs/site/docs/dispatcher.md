---
title: Dispatcher、認証、label、artifact
description: コマンド解析、owner 認証の範囲と設計案、label の失敗時挙動、artifact の扱い
---

# Dispatcher、認証、label、artifact

このページは `.github/agent/src/dispatch.ts`、`protocol.ts`、`github-tools.ts`、`mastra-runner.ts` と `.github/workflows/*.yml` の現行実装が保証する範囲を記録します。「認証の設計案」は未実装です。

## 実行対象

次の条件をすべて満たす event だけが role の実行に進みます。

| 条件 | workflow | コード | テスト |
| --- | --- | --- | --- |
| `issue_comment` event | `on: issue_comment` と各 job の `if` | `dispatch()` が `GITHUB_EVENT_NAME` を確認 | `protocol.test.ts`、`workflows.test.ts` |
| action が `created` | 各 job の `if` | `isAuthorizedIssueComment()` | 同上 |
| comment 作者の login が repository owner と完全一致 | 各 job の `if`（`github.repository_owner`） | 同関数が `GITHUB_REPOSITORY_OWNER` と `===` で比較 | 同上 |
| comment が GitHub App 経由で投稿されていない（`performed_via_github_app` が null） | 各 job の `if` | 同関数。runner は GitHub API の応答でも確認 | `protocol.test.ts`、`mastra-execution.test.ts`、`workflows.test.ts` |
| その実行（再実行を含む）を始めた人が repository owner と完全一致 | 各 job の `if`（`github.triggering_actor`） | 同関数が `GITHUB_TRIGGERING_ACTOR` と `===` で比較 | `protocol.test.ts`、`mastra-execution.test.ts`、`workflows.test.ts` |
| repository の owner と `owner/name` が実行中の repository と一致 | なし | 同関数と `repositoryIdentity()` | `protocol.test.ts` |

Dispatcher と5つの role workflow の `if` は同じ5条件を持ちます。runner はさらに GitHub API で元 comment を取得し、作者と本文が event と一致することと、`performed_via_github_app` が null であることを再確認します。応答にこの項目がない場合も拒否します。条件を満たさない event では dispatcher は何も出力せず、後続の role job は実行されません。`workflow_dispatch` や `pull_request_target` など他の trigger はありません。

workflow の `==` は大文字小文字を区別しませんが、GitHub の login は大文字小文字を区別せず一意なので、別アカウントが通ることはありません。コードは完全一致で比較するため、大文字小文字の異なる login は拒否されます。

### GitHub App 経由の comment

AI アシスタントなどの GitHub App は、連携した owner の名前で comment を投稿できます。この場合も作者の login は owner になるため、login の一致だけでは本人の投稿と区別できません。GitHub はこの経路の comment に `performed_via_github_app` を設定するので、null でない comment を拒否します。

この条件で区別できるのは GitHub App だけです。owner の personal access token、OAuth App、`gh` コマンドを使って投稿された comment は、本人の投稿と同じ扱いになります。

### 他人による再実行

repository に書き込める人は、過去の run を30日以内なら再実行できます。再実行は元の event をそのまま使うため、comment の作者は owner のままで、これまでの条件だけでは止まりません。GitHub は再実行した人を `github.triggering_actor` に設定するので、owner と違えば拒否します。このとき job は skip され、リアクションも付きません。owner 自身の再実行は、これまでどおり動きます。

### Organization repository の制限

owner の判定は「comment 作者の login」と「repository owner の login」の完全一致だけです。Organization 所有の repository では owner が organization の login になり、個人ユーザーは organization の login と一致しません。そのため現状では、organization 所有の repository を通常のユーザーの comment で起動できません。この制限は意図した安全側の挙動であり、team 所属、権限、`author_association` は一切判定に使いません。

### 認証の設計案（未実装）

組織 repository でも限られた人だけが起動できるようにするための案です。実装前に各 API の応答と必要な token 権限を実測で確認します。

- 許可する主体の指定。`agent.config.ts` に `authorization` を追加し、許可する主体を数値の `comment.user.id` の allowlist で持ちます。login は変更されるため識別子には使いません。設定は default branch のものだけが対象です。`issue_comment` の workflow は default branch の commit で実行されるため、pull request でこの allowlist を書き換えられません。
- 権限による判定。`GET /repos/{owner}/{repo}/collaborators/{username}/permission` の結果が `admin` または `maintain` の場合に許可する案です。`author_association` の `MEMBER` は organization の任意のメンバー、`COLLABORATOR` は read 権限の collaborator も含み得るため、単独の判定には使いません。event の `author_association` は allowlist と組み合わせる補助情報に留めます。
- team 所属。`GET /orgs/{org}/teams/{slug}/memberships/{username}` は組織の members 権限が必要で、`GITHUB_TOKEN` には付与されないと想定します。使う場合は専用の GitHub App token（organization の members: read のみ）を用意します。この token は dispatcher job だけが持ち、role job には渡しません。
- fail closed。API の失敗、設定の欠落、想定外の応答はすべて拒否にします。無効な設定では起動しません。
- 判定の一本化。現在は同じ owner 条件が11箇所にあります（dispatcher workflow の6 job と5つの role workflow の `run` job）。コードの判定を唯一の根拠にし、workflow の `if` には event 種別と action だけを残す案です。そのうえで dispatcher job は判定結果を output に出し、role job はその output だけを見ます。変更が必要な箇所は `dispatch.ts` の `isAuthorizedIssueComment()`、runner の再確認、11個の `if` で、`workflows.test.ts` の owner 条件テストも合わせて更新します。
- テスト。allowlist 内外、権限不足、API 失敗、organization repository の通常 user、login 変更後の同一 id を網羅します。

## Parser と出力の安全性

形式は `@claude --role <role> [--stack <id>] [--mcp <id,...>] <instruction>` です。

- `--role` は先頭に1回だけ置け、固定の5 role のいずれかでなければなりません。
- `--stack` と `--mcp` は各1回まで、値は `^[a-z0-9][a-z0-9-]{0,62}$` に一致する必要があります。`--mcp` はカンマ区切りで、空要素と重複を拒否します。
- 未知の option、重複した option、値のない option、`--role` の後の `--role` は拒否します。parser が拒否した場合や role が未知の場合、dispatcher は何も出力せずに正常終了します。
- 構文が正しくても `agent.config.ts` にない stack や MCP は `resolveSelections()` で拒否します。この場合 dispatcher は出力を書かずに失敗します（role job は実行されません）。
- `instruction` は文字列データとして保持します。改行、`${{ }}`、`$(...)`、`::set-output` を含んでも解釈しません。

`GITHUB_OUTPUT` に書くのは `role=<固定の5 role のいずれか>` の1行だけです。固定語彙で検証済みの値のため、delimiter 構文（`name<<EOF`）は不要で、instruction 由来の改行を含む値を書く経路はありません。Workflow の `${{ }}` は `if`、`env`、`with`、cache key だけで使い、`run:` には含みません。`github.event.comment.body` や issue の title/body は workflow に現れません。`needs.dispatch.outputs.role` は `if` の比較だけに使います。`workflows.test.ts` がこれらを静的に検査します。owner 条件は式全体の完全一致で比較するため、条件を足して緩める変更は失敗します。この6つ以外の workflow（`.yml` と `.yaml`）は、`pull_request` と `push` だけで起動し、secret を使わず `contents: read` だけを持つ CI に限ります（[CI](ci.md)）。

## Role と workflow の一致

`workflows.test.ts` は、設定された role、`.github/workflows/claude-role-<role>.yml`、dispatcher の job が同じ5 role であること、各 workflow が `workflow_call` と固定の `AGENT_ROLE` を持つこと、dispatcher の job 権限が呼び出し先 workflow の権限と一致することを確認します。権限は tool から導出した必要分を満たします。`contents` は `reviewer` が `read`、他の4 role が `write` です。

## Label の意味

- Issue。`Agent Generated` label の存在確認と作成を試みた後、同じ作成 request に label を含めます。GitHub は呼び出し元が label を設定できない場合に label を黙って落とすことがあるため、応答の `labels` に含まれることを確認し、含まれなければ「issue は作成済みだが label は未確認」として失敗を返します。作成済みの issue は取り消しません。
- Pull request。GitHub の PR 作成 API には label を含められません。作成後に label を付け、失敗した場合は close を試みます。close も失敗し得るため、label のない open な PR が残る場合があります。close の結果にかかわらず label 付与の失敗を返します。
- いずれも atomic な保証ではありません。API の失敗、crash、権限変更、並行する操作で、期待する label がない成果物が残り得ます。保証が必要な場合は別の repository automation で検証してください。

## Artifact

| 項目 | 内容 |
| --- | --- |
| 生成元 | `mastra-runner.ts` の `writeRunArtifact()`。Dispatcher は artifact を作りません |
| 内容 | `schema_version`、role、repository、issue 番号、comment id、stack、MCP、model、`status`（`completed`/`failed`）、出力の長さ、結果 comment の URL、時刻。instruction、model の出力、token は含みません |
| 保存場所 | runner 上の `.github/agent/artifacts/run-<GITHUB_RUN_ID>-<GITHUB_RUN_ATTEMPT>.json`（file 0600、directory 0700、git 管理外）。Actions artifact は `claude-role-<role>-artifacts`（`actions/upload-artifact@v7.0.2`）。保持期間は repository の設定に従います |
| upload 条件 | role workflow の `run` job が owner 条件を満たして開始されたとき、runner step の成否にかかわらず `if: always()` で実行します。`if-no-files-found: warn` |
| 書き込みの時点 | event と設定を検証し、GitHub API で comment と issue を確認した後の `try` の `finally` で書き込みます。agent の実行や結果 comment の投稿が失敗した場合は `status: "failed"` で残ります |
| 失敗時 | 検証の前に失敗した場合（環境変数の欠落、owner/event の不一致、設定の不備、comment の確認失敗、skill の読み込み失敗、有効な tool がない場合）はファイルが作られず、upload は warning を出し、job は runner step の失敗で失敗します。`finally` 内の metadata や step summary の書き込みが失敗した場合は、機密を含まないログだけを残し、元のエラーや結果を置き換えません。upload step 自体の失敗は `continue-on-error` を指定していないため job の失敗になります |

`upload-artifact` v4.4 以降は `.` で始まるファイルとディレクトリを除外します。v7.0.2 の `dist/upload/index.js` を読み、除外の判定が走査された各項目の basename だけに対して行われることを確認しました。upload 対象は `artifacts/` から始まるため、`.github` を含む path でも `run-*.json` は対象になります。実際の GitHub Actions 上での upload は未実行で、この点はコードの読解に基づきます。

## 起動 comment のリアクション

role の実行が始まると、runner は起動した comment に GitHub のリアクションを付けます。どの comment を処理しているか、終わったかを、issue や PR の画面で確かめるための印です。

| リアクション | 付ける時点 |
| --- | --- |
| 👀 `eyes` | runner が owner の条件を確認した直後 |
| 👍 `+1` | 結果 comment を投稿した後 |
| 😕 `confused` | runner がエラーで終わったとき。理由は run のページで確認します |

- 絵文字は `mastra-runner.ts` の `TRIGGER_REACTIONS` で決めています。GitHub が受け付けるリアクションは8種類で、✅ はありません。
- 条件を満たさない comment には何も付けません。
- リアクションを付けられなくても、ログに残すだけで、run の結果とエラーは変わりません。
- リアクションには `issues: write` が必要です。PR の comment でも同じ API を使います。5つの role workflow はすべてこの権限を持っています。
- dispatcher の job は `issues` の権限を持たないため、設定にない stack や MCP を指定して dispatcher が失敗したときは、何も付きません。
- job の取り消しや時間切れでは 👀 だけが残ります。失敗した run を再実行すると、前の 😕 は残ったまま新しい印が加わります。

## 失敗理由の表示

失敗した run は、理由を1行の error annotation としてログと run のページに出します。role の実行まで進んで失敗した場合は、step summary にも `Failure reason` が残ります。結果 comment は投稿せず、起動した comment に 😕 を付けます。

公開 repository のログは誰でも読めるため、理由は `src/failure.ts` の `HarnessError` だけから作ります。文面は固定の文章、設定の識別子、環境変数の名前、HTTP status などの番号に限ります。token、comment や issue の本文、model の出力、SDK などの依存ライブラリが返したエラー文は含めません。想定外のエラーは、詳細を省いたことだけを表示します。

| 表示 | 主な原因 |
| --- | --- |
| `Required runner environment is missing: CLAUDE_CODE_OAUTH_TOKEN` | secret が未登録、または名前が違う |
| `authentication_failed` | token が無効、または期限切れ |
| `rate_limit`、`billing_error` | Claude の利用上限、または支払い |
| `model_not_found` | role に設定した model が使えない |
| `error_max_turns` | 答えが出る前に turn の上限（8回）に達した |
| `GitHub API request failed (<status>)` | comment や issue の取得、または結果の投稿に失敗 |

SDK は API のエラーを `subtype: "success"` と `is_error: true` の組で返すことがあります。この結果は失敗として扱い、エラー文を結果 comment に投稿しません。
