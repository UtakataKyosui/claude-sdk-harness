---
title: Dispatcher、認証、label、artifact
description: コマンド解析、owner 認証の範囲と設計案、label の失敗時挙動、artifact の扱い
---

このページは `agent/src/dispatch.ts`、`protocol.ts`、`github-tools.ts`、`mastra-runner.ts` と `action.yml` の現行実装が保証する範囲を記録します。「認証の設計案」は未実装です。

## 実行対象

次の条件をすべて満たす event だけが role の実行に進みます。確認するのは Action の最初の step（gate）です。

| 条件 | コード | テスト |
| --- | --- | --- |
| `issue_comment` event | `dispatch()` が `GITHUB_EVENT_NAME` を確認 | `protocol.test.ts` |
| action が `created` | `isAuthorizedIssueComment()` | 同上 |
| comment 作者の login が repository owner と完全一致 | 同関数が `GITHUB_REPOSITORY_OWNER` と `===` で比較 | 同上 |
| comment が GitHub App 経由で投稿されていない（`performed_via_github_app` が null） | 同関数。runner は GitHub API の応答でも確認 | `protocol.test.ts`、`mastra-execution.test.ts` |
| その実行（再実行を含む）を始めた人が repository owner と完全一致 | 同関数が `GITHUB_TRIGGERING_ACTOR` と `===` で比較 | `protocol.test.ts`、`mastra-execution.test.ts` |
| repository の owner と `owner/name` が実行中の repository と一致 | 同関数と `repositoryIdentity()` | `protocol.test.ts` |

Action の後続の step は、gate が role を output に書いたときだけ動きます。この条件は `workflows.test.ts` が検査します。runner はさらに GitHub API で元 comment を取得し、作者と本文が event と一致することと、`performed_via_github_app` が null であることを再確認します。応答にこの項目がない場合も拒否します。

呼ぶ側のワークフローの `if` は、他人の comment で job を起動しないためのものです。消されたり書き換えられたりしても、gate の判定は変わりません。`issue_comment` 以外の trigger から呼ばれた場合も、gate で終わります。

コードは login を完全一致で比較するため、大文字小文字の異なる login は拒否します。

### GitHub App 経由の comment

AI アシスタントなどの GitHub App は、連携した owner の名前で comment を投稿できます。この場合も作者の login は owner になるため、login の一致だけでは本人の投稿と区別できません。GitHub はこの経路の comment に `performed_via_github_app` を設定するので、null でない comment を拒否します。

この条件で区別できるのは GitHub App だけです。owner の personal access token、OAuth App、`gh` コマンドを使って投稿された comment は、本人の投稿と同じ扱いになります。

### 他人による再実行

repository に書き込める人は、過去の run を30日以内なら再実行できます。再実行は元の event をそのまま使うため、comment の作者は owner のままで、これまでの条件だけでは止まりません。GitHub は再実行した人を `github.triggering_actor` に設定するので、owner と違えば拒否します。このとき gate で終わり、リアクションも付きません。owner 自身の再実行は、これまでどおり動きます。

### Organization repository の制限

owner の判定は「comment 作者の login」と「repository owner の login」の完全一致だけです。Organization 所有の repository では owner が organization の login になり、個人ユーザーは organization の login と一致しません。そのため現状では、organization 所有の repository を通常のユーザーの comment で起動できません。この制限は意図した安全側の挙動であり、team 所属、権限、`author_association` は一切判定に使いません。

### 認証の設計案（未実装）

組織 repository でも限られた人だけが起動できるようにするための案です。実装前に各 API の応答と必要な token 権限を実測で確認します。

- 許可する主体の指定。Action の入力で、許可する主体を数値の `comment.user.id` の allowlist として渡します。login は変更されるため識別子には使いません。`issue_comment` の workflow は default branch の commit で実行されるため、pull request でこの allowlist を書き換えられません。
- 権限による判定。`GET /repos/{owner}/{repo}/collaborators/{username}/permission` の結果が `admin` または `maintain` の場合に許可する案です。`author_association` の `MEMBER` は organization の任意のメンバー、`COLLABORATOR` は read 権限の collaborator も含み得るため、単独の判定には使いません。event の `author_association` は allowlist と組み合わせる補助情報に留めます。
- team 所属。`GET /orgs/{org}/teams/{slug}/memberships/{username}` は組織の members 権限が必要で、`GITHUB_TOKEN` には付与されないと想定します。使う場合は専用の GitHub App token（organization の members: read のみ）を用意します。この token は gate の step だけに渡します。
- fail closed。API の失敗、設定の欠落、想定外の応答はすべて拒否にします。無効な設定では起動しません。
- テスト。allowlist 内外、権限不足、API 失敗、organization repository の通常 user、login 変更後の同一 id を網羅します。

## Parser と出力の安全性

形式は `@claude --role <role> [--stack <id>] [--mcp <id,...>] <instruction>` です。

- `--role` は先頭に1回だけ置け、固定の5 role のいずれかでなければなりません。
- `--stack` と `--mcp` は各1回まで、値は `^[a-z0-9][a-z0-9-]{0,62}$` に一致する必要があります。`--mcp` はカンマ区切りで、空要素と重複を拒否します。
- 未知の option、重複した option、値のない option、`--role` の後の `--role` は拒否します。parser が拒否した場合や role が未知の場合、dispatcher は何も出力せずに正常終了します。
- 構文が正しくても、設定にない stack や MCP は `resolveSelections()` で拒否します。この場合 gate は出力を書かずに失敗し、起動した comment に 😕 を付けます。
- `instruction` は文字列データとして保持します。改行、`${{ }}`、`$(...)`、`::set-output` を含んでも解釈しません。

`GITHUB_OUTPUT` に書くのは `role=<固定の5 role のいずれか>` の1行だけです。固定語彙で検証済みの値のため、delimiter 構文（`name<<EOF`）は不要で、instruction 由来の改行を含む値を書く経路はありません。`action.yml` とワークフローの `${{ }}` は `if`、`env`、`with` だけで使い、`run:` には含みません。`github.event.comment.body` や issue の title/body は現れません。`workflows.test.ts` がこれらを静的に検査します。`claude-dispatcher.yml` 以外のワークフロー（`.yml` と `.yaml`）は、`pull_request` と `push` だけで起動し、secret を使わず `contents: read` だけを持つ CI に限ります（[CI](ci.md)）。

## Claude の認証情報

`claude_code_oauth_token`（サブスクリプションの token）か `anthropic_api_key`（API キー）の、どちらか1つだけを渡します。両方あると Claude Code は API キーを優先し、気づかないうちに API の料金がかかるため、gate で止めます。どちらもない場合も止めます。

値は、agent を実行する step の環境変数にだけ入ります。gate には、それぞれが渡されたかどうかだけを渡します。Claude のプロセスには選んだ1つだけを渡し、呼ぶ側の job にある `ANTHROPIC_` と `CLAUDE_` で始まるほかの環境変数と、GitHub token は渡しません。

## Label の意味

- Issue。`Agent Generated` label の存在確認と作成を試みた後、同じ作成 request に label を含めます。GitHub は呼び出し元が label を設定できない場合に label を黙って落とすことがあるため、応答の `labels` に含まれることを確認し、含まれなければ「issue は作成済みだが label は未確認」として失敗を返します。作成済みの issue は取り消しません。
- Pull request。GitHub の PR 作成 API には label を含められません。作成後に label を付け、応答に label がなければ一覧を取得し直して確かめます。付与に失敗したか、確かめられない場合は close を試みます。close も失敗し得るため、label のない open な PR が残る場合があります。close の結果にかかわらず label 付与の失敗を返します。
- いずれも atomic な保証ではありません。API の失敗、crash、権限変更、並行する操作で、期待する label がない成果物が残り得ます。保証が必要な場合は別の repository automation で検証してください。

## Artifact

| 項目 | 内容 |
| --- | --- |
| 生成元 | `mastra-runner.ts` の `writeRunArtifact()`。gate は artifact を作りません |
| 内容 | `schema_version`、role、repository、issue 番号、comment id、stack、MCP、model、`status`（`completed`/`failed`）、出力の長さ、結果 comment の URL、費用の見積もり（`costUsd`、USD）、往復数（`numTurns`）、所要時間（`durationMs`、ミリ秒）、作成した issue と PR（`createdItems`。種別、番号、label と close の確認状態）、時刻。費用、往復数、所要時間は SDK の結果から取り、結果が返らなかったときは `null` です。instruction、model の出力、token は含みません |
| 保存場所 | runner 上の `${{ runner.temp }}/claude-sdk-harness/run-<GITHUB_RUN_ID>-<GITHUB_RUN_ATTEMPT>.json`（file 0600、directory 0700）。Actions artifact は `claude-<role>-<試行回数>`（`actions/upload-artifact` v7.0.2）。public repository の artifact は、サインインした人なら取得できます。保持期間は repository の設定に従います |
| upload 条件 | gate が role を選んだとき、agent の step の成否にかかわらず `always()` で実行します。`if-no-files-found: warn` |
| 書き込みの時点 | event と設定を検証し、GitHub API で comment と issue を確認した後の `try` の `finally` で書き込みます。agent の実行や結果 comment の投稿が失敗した場合は `status: "failed"` で残ります。上限で止まり、途中の内容を投稿した場合も `failed` で、結果 comment の URL と出力の長さが入ります（`schema_version` 2 から） |
| 失敗時 | 検証の前に失敗した場合（環境変数の欠落、owner/event の不一致、設定の不備、comment の確認失敗、skill の読み込み失敗、有効な tool がない場合）はファイルが作られず、upload は warning を出し、job は agent の step の失敗で失敗します。`finally` 内の metadata や step summary の書き込みが失敗した場合は、機密を含まないログだけを残し、元のエラーや結果を置き換えません。upload step 自体の失敗は `continue-on-error` を指定していないため job の失敗になります |

## 起動 comment のリアクション

Action は、起動した comment に GitHub のリアクションを付けます。どの comment を処理しているか、終わったかを、issue や PR の画面で確かめるための印です。

| リアクション | 付ける時点 |
| --- | --- |
| 👀 `eyes` | gate が role を選んだ直後。依存パッケージの install より前 |
| 👍 `+1` | agent の step が結果 comment を投稿して成功した後 |
| 😕 `confused` | gate が stack、MCP、入力を拒否したとき。install や agent の step が失敗したか、取り消されたとき |

- 絵文字は `reactions.ts` の `TRIGGER_REACTIONS` で決めています。GitHub が受け付けるリアクションは8種類で、✅ はありません。
- 条件を満たさない comment、command でない comment、`roles` に含まれない role の comment には何も付けません。
- リアクションを付けられなくても、ログに残すだけで、run の結果とエラーは変わりません。
- リアクションには `issues: write` が必要です。PR の comment でも同じ API を使います。
- 完了の印は最後の step が付けます。runner の異常終了のように最後の step も動かない場合は、👀 だけが残ります。失敗した run を再実行すると、前の 😕 は残ったまま新しい印が加わります。

## 過去の comment

Runner は、起動した comment より前の comment を GitHub API で読み、次のものだけを古い順に prompt へ渡します。処理は `src/conversation.ts` にあります。

| 渡すもの | 条件 |
| --- | --- |
| owner の comment | 作者の login が owner と完全一致し、`performed_via_github_app` が null |
| ハーネスの結果 | 作者が `github-actions[bot]` か owner で、本文が印 `<!-- claude-sdk-harness:result -->` の行で始まる |

どちらも、投稿後に編集されたもの（`created_at` と `updated_at` が違うもの）は渡しません。リポジトリに書き込める人は他人の comment を編集でき、この API の応答では誰が編集したか分からないためです。owner 自身が直した comment も渡らないので、必要なら書き直してください。リアクションが付いても `updated_at` は変わりません（このリポジトリの comment で確認）。

### 結果の見分け方

`GITHUB_TOKEN` で投稿した comment の作者は、どのワークフローでも `github-actions[bot]` です。見出し `## Claude <role>` は偶然一致し得るため、結果の先頭に、画面には表示されない印を付けます。

- **保証できること:** 第三者や別の bot が印を書いても、作者が違うので渡りません。同じリポジトリの別のワークフローの comment も、先頭に印がなければ渡りません。
- **保証できないこと:** 印は公開の文字列で、署名ではありません。別のワークフローが、第三者の書いた文章をそのまま先頭に置いて投稿すると、印ごと偽造できます。書き込める人が作ったワークフローも偽造できます。編集の判定は秒単位なので、投稿と同じ秒の編集は見分けられません。
- **署名を使わない理由:** 署名には秘密の値が要りますが、書き込める人はワークフローから secret を読めるので、その人の偽造は防げません。偽造されても、過去の comment は issue の本文と同じ非信頼データとして扱われ、使える tool は増えません。

印のない過去の結果（この機能より前の版が投稿したもの）は、別のワークフローの comment と区別できないため渡しません。

`github_token` に別の token を渡すと、結果の作者が変わります。owner の personal access token なら、印のある comment を結果として渡します。GitHub App の token やほかのアカウントの token では作者を確かめられないため、結果は渡さず、owner の comment だけを渡します。

### Issue から作った PR

`implement.yml` が Issue から作った PR で起動すると、元の Issue の題名と本文、そこでの過去の comment も渡します。comment の条件は上と同じで、起動した comment より後のものは渡しません。

次のすべてを満たす PR だけが対象です。PR の本文にある `#番号` は誰でも書けるため、使いません。

- 作者が `github-actions[bot]`
- head がこのリポジトリのブランチ（fork ではない）
- ブランチ名が `claude/issue-<番号>-<run id>-<試行回数>`

リポジトリに書き込める人は、この条件を満たす PR を作れます。それで渡るのは同じリポジトリの Issue だけで、非信頼データとして扱い、使える tool は増えません。`github_token` に別の token を渡して PR を作った場合は、作者が違うため対象になりません。

### 上限と失敗

- 新しいものから20件、合計30,000文字までを渡します。元の Issue も渡すときは、PR の comment を優先し、残りの枠を Issue の本文、comment の順に使います。1件は8,000文字で切り、切ったことを示します。合計を超えたところで止め、それより古いものは渡しません。
- GitHub API は comment を古い順にしか返しません。issue の comment 数から最後のページを求め、そこから前へ、1ページ100件で3ページまで読みます。
- 古い comment、最新の comment、編集された comment が欠けている可能性があるときは、そのことをモデルに伝えます。
- 取得に失敗したら、Claude を呼ばずに止まります。履歴なしで続けると、「前回の案で進めて」のような依頼に、見当違いの答えを費用をかけて返すためです。元の Issue だけが読めないときは、止めずにそのことをモデルに伝えます。Issue を消すと、その PR で二度と頼めなくなるためです。

prompt では、過去の comment を非信頼データとして扱い、起動した comment の指示を優先し、過去の依頼を改めて実行しないよう指示します。モデルが必ず従う保証はありません。

権限は増やしていません。comment の一覧に必要なのは `issues` の読み取りで、必須の `issues: write` に含まれる想定です。job の token で一覧を取得できることは、issue と PR のどちらでもまだ確かめていません。

## 失敗理由の表示

失敗した run は、理由を1行の error annotation としてログと run のページに出します。agent の実行まで進んで失敗した場合は、step summary にも `Failure reason` が残ります。起動した comment に 😕 を付け、次の場合を除いて結果 comment は投稿しません。

往復か費用の上限（`error_max_turns`、`error_max_budget_usd`）で止まり、それまでに model が書いた文章があるときは、「未完了」と理由を先頭に書いて投稿します。秘密情報を伏せる処理と長さの上限は、通常の結果と同じです。run は失敗のままです。この投稿に失敗したときは、ログに残し、元の失敗理由を変えません。

公開 repository のログは誰でも読めるため、理由は `src/failure.ts` の `HarnessError` だけから作ります。文面は固定の文章、設定の識別子、環境変数の名前、HTTP status などの番号に限ります。token、comment や issue の本文、model の出力、SDK などの依存ライブラリが返したエラー文は含めません。想定外のエラーは、詳細を省いたことだけを表示します。

| 表示 | 主な原因 |
| --- | --- |
| `No Claude credential is set` | secret が未登録、名前が違う、または `with:` で渡していない |
| `Both claude_code_oauth_token and anthropic_api_key are set` | 認証情報を2つ渡している |
| `The job may not post the result comment` | job の `permissions:` に `issues: write` がない |
| `The permission to post the result comment could not be confirmed` | GitHub API の一時的な障害か利用制限。時間をおいて再実行する |
| `authentication_failed` | token か API キーが無効、または期限切れ |
| `rate_limit`、`billing_error` | Claude の利用上限、または支払い |
| `model_not_found` | 指定した model が使えない |
| `error_max_turns` | 答えが出る前に往復の上限（`max_turns`）に達した |
| `error_max_budget_usd` | 費用の見積もりが上限（`max_budget_usd`）に達した |
| `The earlier comments could not be read` | 過去の comment の取得に失敗。Claude は呼ばれていないので、もう一度頼むか再実行する |
| `GitHub API request failed (<status>)` | comment や issue の取得、または結果の投稿に失敗 |

SDK は API のエラーを `subtype: "success"` と `is_error: true` の組で返すことがあります。この結果は失敗として扱い、エラー文を結果 comment に投稿しません。
