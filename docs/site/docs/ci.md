---
title: CI
description: PR と main への push で自動実行する検査、Lean を省く条件、fork からの PR を動かすための制限、cache の扱い
---

# CI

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
