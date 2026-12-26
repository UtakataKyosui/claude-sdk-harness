---
title: CI
description: PR と main への push で自動実行する検査、Lean を省く条件、fork からの PR を動かすための制限、cache の扱い、Dependabot と自動マージ
---

`.github/workflows/ci.yml` は、すべての pull request と `main` への push で次の5つの job を並列に実行します。Claude は呼びません。

| job（check の名前） | 内容 | 実行する条件 |
| --- | --- | --- |
| `Agent tests and types` | `.github/agent` の `pnpm test` と `pnpm typecheck` | 毎回 |
| `Action gate` | `action.yml` を実際の runner で読み込む。comment の event ではないので、最初の確認で終わる | 毎回 |
| `AEL specification` | `ael check --strict`。仕様の変更点を step summary に表示 | 毎回 |
| `Documentation build` | `docs/site` の build と `blume doctor` | 毎回 |
| `Lean proofs` | `proofs/` の `lake build`（証明、共通の表の照合、axiom 検査） | PR では `proofs/`、`flake.nix`、`flake.lock`、`ci.yml` のどれかを変えたとき。`main` への push では毎回 |

Lean だけを条件付きにしているのは、toolchain の取得が約 2.6 GiB あるためです。対象外の PR でも job は起動し、build を省いて成功します。省いたことは step summary に出ます。workflow の `paths` で絞ると check が pending のまま残り、必須 check に設定した PR をマージできなくなるため、使っていません。`protocol.ts` や `dispatch.ts` だけを変えた PR では Lean は動きませんが、共通の表との照合は `pnpm test` に含まれます。

PR に新しい commit を push すると、その PR の古い実行を取り消します。`main` の実行は取り消しません。

## AEL の仕様変更

CI は `ael check` に `--yes` を付けます。`.ael/` を変えた PR でも、変更後の仕様でコードを検査するためです。仕様の変更が妥当かどうかは CI では判断しないので、step summary の差分をレビューで確認してください。

## 権限と cache

public repository の PR は、fork から任意のコードを持ち込めます。CI はそのコードを実行する前提で、次のように制限しています。

- 起動は `pull_request` と `push` だけです。`pull_request_target` は使いません。
- 権限は `contents: read` だけで、secret を参照しません。`CLAUDE_CODE_OAUTH_TOKEN` は CI に渡りません。
- `persist-credentials: false` で checkout し、git の認証情報を残しません。
- 使う action は `actions/checkout`、`actions/setup-node` と、その commit の Action 自身（`$/`）だけで、`actions.lock` に固定しています。Nix は公式の installer を版と SHA-256 で固定して導入します。
- `cache-mode: none` で、Actions の cache を読みも書きもしません。

[GitHub のドキュメント](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching)によれば、PR の実行が作る cache はその PR の再実行からしか復元できません。一方、`main` への push が作る cache は、`issue_comment` で起動する実行から復元できます。CI は cache を書かず、Action も cache を読まないため、CI の中で動いた依存パッケージが、token を持つ実行に影響する経路はありません。

これらの制限は `workflows.test.ts` が検査し、AEL の不変条件 `ci_is_unprivileged` に束縛しています。制限を1つずつ緩めた `ci.yml` が拒否されることも、同じテストで確認しています。ただし、PR は `ci.yml` とテストの両方を書き換えられます。`.github/` と `.ael/` の変更は、check の成否とは別にレビューしてください。

## Action の固定

`action.yml` が中で使う action は commit SHA で固定し、版をコメントで示します。このリポジトリのワークフローは `$/` で Action を呼ぶため、中の action も `actions.lock` に載せる必要があります。`gh actions-lock` が両方をまとめて扱います。`workflows.test.ts` は、`action.yml` の SHA、版のコメント、`actions.lock` の3つが一致することを確かめます。

## Dependabot と自動マージ

`.github/dependabot.yml` により、Dependabot が週に1回、公開から7日以上たった版への更新を PR にします。

| 対象 | PR の単位 | マージ |
| --- | --- | --- |
| npm（`.github/agent`、`docs/site`）の minor と patch | ディレクトリごとに1つ | 必須 check が通れば自動 |
| npm の major | パッケージごと | owner がレビューして手動 |
| npm の脆弱性の修正（リポジトリの設定で有効にした場合） | パッケージごと | owner がレビューして手動 |
| GitHub Actions（ワークフロー、`action.yml`、`actions.lock`） | action ごと | owner がレビューして手動 |

Dependabot は、`action.yml` の中の action も含めて `actions.lock` を更新します。GitHub Actions を自動マージしないのは、`.github/` の変更は check の成否とは別にレビューする方針だからです。また、`GITHUB_TOKEN` にはワークフローのファイルを変える権限がありません。Nix（`flake.lock`）、Lean、CI で直接指定している Node.js、pnpm、Nix、AEL の版は、Dependabot の対象にしていません。

### 必要な設定

自動マージには、リポジトリの Settings で次の2つが必要です。

1. General の「Allow auto-merge」を有効にする。
2. Rules の Rulesets で `main` を対象にした branch ruleset を作り、「Require status checks to pass」に、このページの最初の表にある5つの check を追加する。

どちらかがないと `Enable auto-merge` の job が失敗し、PR はマージされずに残ります。必須にしていない check は、失敗していてもマージを止めません。

### 仕組み

`dependabot-auto-merge.yml` は、作者が `dependabot[bot]` で、ブランチ名が npm の `auto-merge` グループを示す PR だけを対象にします。書き込み権限を持つため、checkout も action の利用もせず、PR のコードを実行しません。

`gh pr merge --auto` は使いません。必須 check がないときは、CI の完了を待たずにその場でマージするためです。代わりに `enablePullRequestAutoMerge` を直接呼びます。これは予約だけを行い、待つ条件がなければ失敗します。

`GITHUB_TOKEN` によるマージは、`main` への push の CI を起動しません。検査は PR の時点のものだけです。自動マージで変わるのは `main` だけで、`v1` などのタグは動かないため、Action を使う側には次のリリースまで届きません。このリポジトリ自身の comment による実行は `main` を使うため、すぐに新しい版で動きます。
