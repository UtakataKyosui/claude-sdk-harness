---
title: CI
description: PR と main への push で自動実行する検査、Lean を省く条件、fork からの PR を動かすための制限、cache の扱い、Dependabot と自動マージ
---

`.github/workflows/ci.yml` は、すべての pull request と `main` への push で次の6つの job を並列に実行します。Claude は呼びません。

| job（check の名前） | 内容 | 実行する条件 |
| --- | --- | --- |
| `Agent tests and types` | `agent` の `pnpm test` と `pnpm typecheck`。[reviewer の評価](evaluation.md)は、採点などのテストだけを動かす | 毎回 |
| `Production runner smoke test` | 配布と同じ production 依存・Node.js 直接実行で、GitHub と SDK を模擬して起動から結果投稿まで検査 | 毎回 |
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

これらの制限は `workflows.test.ts` が検査し、AEL の不変条件 `ci_is_unprivileged` に束縛しています。制限を1つずつ緩めた `ci.yml` が拒否されることも、同じテストで確認しています。ただし、PR は `ci.yml` とテストの両方を書き換えられます。`.github/`、`agent/`、`.ael/` の変更は、check の成否とは別にレビューしてください。

## Action の固定

`action.yml` が中で使う action は commit SHA で固定し、版をコメントで示します。このリポジトリのワークフローは `$/` で Action を呼ぶため、中の action も `actions.lock` に載せる必要があります。`gh actions-lock` が両方をまとめて扱います。`workflows.test.ts` は、`action.yml` の SHA、版のコメント、`actions.lock` の3つが一致することを確かめます。

## Dependabot と自動マージ

`.github/dependabot.yml` により、Dependabot が週に1回、依存の更新を PR にします。脆弱性の修正は例外で、見つかりしだい PR にします。

エージェントのコードは、`.github/` の下ではなく直下の `agent` に置きます。npm の対象が `.github/` 配下にあると、Dependabot は更新を計算できても、PR の作成を GitHub に拒否されるためです（[dependabot-core の報告](https://github.com/dependabot/dependabot-core/issues/15237)）。

### 通常の更新

自動でマージするのは、次の条件をすべて満たす更新だけです。

1. **時間がたっている。** 公開から patch は7日、minor は14日、major は30日、GitHub Actions は14日が過ぎるまで、PR を作りません。壊れた版や悪意のある版が見つかり、取り下げられるのを待つためです。
2. **互換性を壊さない版と示されている。** minor と patch だけです。`0.x` は patch でも互換性を壊すことがあるため、対象にしません。
3. **壊れたら CI で分かる。** 版の番号は作者の申告にすぎないので、CI が実際に動かすパッケージだけを名前で指定しています。新しく加えた依存は、指定するまで手動です。
4. **必須 check がすべて通る。**

| 対象 | マージ | 理由 |
| --- | --- | --- |
| `typescript`、`tsx`、`@types/node`、`@octokit/*` の型の minor と patch | 自動 | テストと型チェックで使う。Action の利用時には入らない |
| `blume` の minor と patch | 自動 | CI がサイトを build して検査する |
| `@anthropic-ai/claude-agent-sdk`、`@mastra/core`、`zod` | 手動 | Claude の認証情報を扱う実行に入る。テストは SDK の呼び出しを置き換えるので、実際の動作の変化は CI で分からない |
| `wrangler` | 手動 | CI で動かさない。サイトの公開に使う |
| 通常の更新の major | 手動 | 互換性を壊す変更を含む |
| GitHub Actions（ワークフロー、`action.yml`、`actions.lock`） | 手動 | 下の説明を参照 |

手動の PR では、本文に載るリリースノートで互換性を壊す変更を確かめてください。Claude Agent SDK と Mastra の更新は、マージした後に comment で role を1回動かし、問題がないことを確かめてからリリースします。

### 脆弱性の修正

脆弱なまま待つほうが危険なので、npm の修正は、待機期間も上の条件もなしで、必須 check が通りしだい自動でマージします。Claude Agent SDK などの実行時の依存、間接的な依存、major も含みます。そのため、CI で分からない動作の変化が `main` に入ることがあります。

次の場合は、すぐに手で対応してください。

- **必須 check が失敗した。** 修正はディレクトリごとに1つの PR にまとまるため、1つの失敗がほかの修正も止めます。
- **Dependabot が PR を作れない。** 間接的な依存を、親が許す範囲で直せないときに起きます。下の手順で直してください。
- **GitHub Actions の修正。** 待機期間なしで PR になりますが、`GITHUB_TOKEN` ではワークフローと `actions.lock` の変更をマージできません。
- **Action の実行時の依存の修正。** `main` に入っただけでは、`v1` を使う側に届きません。[リリース](distribution.md)が必要です。

### Dependabot が直せない間接的な依存

このとき Dependabot のログには `security_update_not_possible` が出ますが、PR も失敗する check もできません。気づく手段は、リポジトリの Security タブにある Dependabot alerts だけです。リリースの前と、GitHub から警告の通知が来たときに確かめ、PR のない警告は次の手順で直します。

1. 警告が出た lock のディレクトリ（`docs/site` か `agent`）で `corepack pnpm install --frozen-lockfile` を実行し、`corepack pnpm audit` と `corepack pnpm why <package>` で脆弱な版とその親を調べます。`why` に出ない親もあるので、lock の `snapshots` も見ます。
2. 親が許す範囲に修正版があれば、lock だけを更新します。`package.json` の `pnpm.overrides` に `"<package>@<脆弱な範囲>": "^<修正版>"` を一時的に書いて `corepack pnpm install --no-frozen-lockfile` を実行し、`overrides` を戻してもう一度実行します。`pnpm update --depth Infinity <package>` は無関係な依存も動かすので使いません。
3. 範囲の外なら、親の更新を先に検討します。できなければ `pnpm.overrides` を残します。major を上げるときは、`<親>@<major>><package>` の形で親ごとに絞り、親が使う API を実際に動かして確かめます。
4. `git diff` で、目的の package 以外が lock で変わっていないことを確かめます。pnpm 9 は `agent` の lock から `libc:` の行を消すことがあるので、消えていたら戻します。
5. `corepack pnpm audit` が脆弱性なしと答えることと、CI と同じ検査が通ることを確かめます。`docs/site` では、変更前後の `dist` も `diff -r` で比べます。

2026年12月27日の `main`（`14398cc`）では、#33 の修正対象について `docs/site` の lock が `domutils@4.1.2` と `path-to-regexp@6.3.0` / `8.4.2`、`agent` の lock が `hono@4.13.28` を参照しています。修正 PR #39 の CI は全ジョブ成功しています。Dependabot alerts の8件が closed になったかは Security タブで別途確認します。

CI では `pnpm audit` を実行しません。新しい警告が公開されただけで、無関係な PR まで失敗するためです。

`docs/site` の次の `overrides` は、親が修正版に対応したら消してください。

| 対象 | 理由 |
| --- | --- |
| `epub-gen-memory` の `css-select`、`dom-serializer`、`domutils`、`htmlparser2` | `domutils` 4.1.0 以上が必要。`domutils` だけを上げると、古い `css-select` が使う `isTag` がなく壊れるので、4つをそろえる |
| `svgo` の `css-select` | `domutils` 4.1.0 以上を使う `css-select` 7 にする |
| `path-to-regexp` | `@vercel/routing-utils` が 6.1.0 に固定している。6.3.0 は、1つの区切りに複数の引数がある経路の正規表現を変える。このサイトは Vercel の adapter を使わない |

### 注意

待機期間は、`package.json` に書いた依存に対するものです。それらが間接的に使うパッケージには、公開から間もない版が入ることがあります。自動マージを止めたい PR では、マージされる前に「Disable auto-merge」を押すか、PR を閉じてください。

Dependabot は、`action.yml` の中の action も含めて `actions.lock` を更新します。GitHub Actions を自動マージしないのは、`.github/` の変更は check の成否とは別にレビューする方針だからです。また、`GITHUB_TOKEN` にはワークフローのファイルを変える権限がありません。Nix（`flake.lock`）、Lean、CI で直接指定している Node.js、pnpm、Nix、AEL の版は、Dependabot の対象にしていません。

### 必要な設定

リポジトリの Settings で次の3つが必要です。

1. General の「Allow auto-merge」を有効にする。
2. Rules の Rulesets で `main` を対象にした branch ruleset を作り、「Require status checks to pass」に、このページの最初の表にある6つの check を追加する。
3. Advanced Security の「Dependabot alerts」と「Dependabot security updates」を有効にする。ないと、脆弱性の修正の PR が作られません。

1 か 2 がないと `Enable auto-merge` の job が失敗し、PR はマージされずに残ります。必須にしていない check は、失敗していてもマージを止めません。

### 仕組み

`dependabot-auto-merge.yml` は、作者が `dependabot[bot]` で、ブランチ名が npm の `auto-merge` グループか脆弱性の修正のグループを示す PR だけを対象にします。書き込み権限を持つため、checkout も action の利用もせず、PR のコードを実行しません。

`gh pr merge --auto` は使いません。必須 check がないときは、CI の完了を待たずにその場でマージするためです。代わりに `enablePullRequestAutoMerge` を直接呼びます。これは予約だけを行い、待つ条件がなければ失敗します。

`GITHUB_TOKEN` によるマージは、`main` への push の CI を起動しません。検査は PR の時点のものだけです。自動マージで変わるのは `main` だけで、`v1` などのタグは動かないため、Action を使う側には次のリリースまで届きません。このリポジトリ自身の comment による実行は `main` を使うため、すぐに新しい版で動きます。
