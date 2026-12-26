---
title: implementation の書き込み設計（未実装）
description: implementation がコードを変更できるようにする3案の比較、推奨案、書き込みの制限、所有者が決めること
---

> **未合意・未実装です。** このページは [Issue #37](https://github.com/UtakataKyosui/claude-sdk-harness/issues/37) の提案で、今の動作の説明ではありません。今の `implementation` は、すでにあるブランチから PR を作ることしかできません（[役割](roles.md)）。数値はすべて提案値です。

**推奨は案 C です。** モデルを動かす job は変更案を出すだけにし、別の job がモデルを使わずに検証して、新しいブランチと draft PR を作ります。テストは agent に実行させず、PR の CI に任せます。

## 前提

- 起動できるのは所有者だけですが、issue、PR、リポジトリの文章は信頼しません。モデルは仕込まれた指示に従うことがあると考えます。
- モデルに shell とローカルのファイルは渡していません。使えるのは、範囲を絞った GitHub の tool だけです。Claude のプロセスに GitHub token は渡しません。
- ただし、token を持つ runner は、Claude Agent SDK や依存パッケージと同じ job で動きます。ここが侵害されると、token の権限をすべて使われます。
- `contents: write` はブランチ単位に絞れません。既存ブランチの更新、PR のマージ、release の作成にも使える権限です。「新しいブランチだけ」という制限は、token ではなくコードと ruleset で守ります。

## 案の比較

| | A. 同じ job で API から commit | B. checkout して編集 | C. job を分ける（推奨） |
| --- | --- | --- | --- |
| 変更の作り方 | tool が検証し、Git Data API で commit を作る | SDK の編集 tool で作業場所を変え、commit して push する | モデルの job は変更案を artifact に出す。書き込む job が検証し、Git Data API で commit を作る |
| モデルの job の権限 | `contents: write`、`issues: write`、`pull-requests: write` | A と同じ | `contents: read`、`issues: write`、`pull-requests: read` |
| 書き込む job の権限 | （同じ job） | （同じ job） | `contents: write`、`issues: write`、`pull-requests: write`。Claude の認証情報は渡さない |
| 指示の仕込みだけで起こる最悪の結果 | 悪意のある変更を含む PR ができる | A に加え、編集 tool の制限を抜けられると、runner 上のファイルや認証情報に届く | A と同じ |
| SDK や依存パッケージが侵害されたときの最悪の結果 | ruleset で守られていないブランチやタグを書き換えられる。Claude の認証情報も漏れる | A と同じ | Claude の認証情報の漏えいと、issue の書き込みまで。コードには検証を通る変更案しか出せない |
| 使う側の手間 | `contents: write` を足す | A と同じ | 呼び方が変わる（[導入](#導入)） |
| 実装の量 | 小 | 大。作業場所の隔離が要る | 中 |

**案 C を選ぶ理由:** 仕込まれた指示への強さは、案 A と変わりません。どちらも同じ検証を通るためです。違いは、最も大きなプログラム（SDK と依存パッケージ）に `contents: write` を渡さないことです。書き込む job は、今の gate と同じく Node.js だけで動かせます。

案 A は、導入の手軽さを優先する場合の選択肢です。案 B は、使う側のファイルを読まないという今の境界を崩し、利点はテストをその場で動かせることだけなので、勧めません。

## 案 C の流れ

1. **モデルの job:** 今と同じ gate を通り、既定ブランチの先頭の commit を基準として記録します。モデルは新しい tool `propose_changes` に、ファイルのパス、変更後の全文、PR の題名と説明を渡します。tool は形式を検証し、artifact に書きます。何も提案しなければ、書き込む job は動きません。
2. **書き込む job:** gate を最初からやり直し、event と API で所有者の comment か確かめます。artifact は信頼せず、[書き込みの制限](#書き込みの制限)をすべて検査します。1つでも違反があれば、一部だけを書かずに全体を拒否します。
3. 基準の commit の上に、blob、tree、commit、新しいブランチ、draft PR の順に作り、`Agent Generated` label を付けます。
4. 結果を comment し、起動した comment に 👍 か 😕 を付けます。

patch ではなく全文を渡すのは、patch の適用に失敗したりずれたりしないようにするためです。その代わり、変更できるのは全文を読めるファイルに限られます。

artifact には変更案の全文が入ります。public リポジトリでは、サインインした人ならだれでも取得できるので、token の形をした文字列を含む案は artifact に書く前に拒否します。実行記録とは別の artifact にし、保持期間を短くします。

## 書き込みの制限

### ブランチ

- 名前はコードが決めます。例: `claude/issue-37-<run id>-<試行回数>`。モデルは名前も基準も指定できません。
- ref は新規作成の API だけを使います。更新の API は呼ばないので、既定ブランチと既存ブランチは変わりません。同じ名前があれば失敗にします。
- PR の base は既定ブランチに固定します。マージ、release、タグの操作は実装しません。
- 導入の条件として、既定ブランチと、配布に使うタグを ruleset で守るよう案内します。コードの不具合に備える、2つ目の防御です。

### ファイル

| 対象 | 扱い |
| --- | --- |
| 拡張子 | `read_file` で読める拡張子だけ |
| `.` で始まるファイルとディレクトリ（`.github/`、`.ael/` を含む） | 不可 |
| `action.yml`、`action.yaml`（どの階層でも） | 不可 |
| 名前に `secret`、`credential`、`token`、`password`、`.env` を含むパス | 不可。ディレクトリ名も調べる |
| lockfile（`pnpm-lock.yaml` など）、`CLAUDE.md`、`AGENTS.md` | 不可。依存パッケージや、ほかの AI の動作を変えるため |
| symlink、submodule、実行権限の変更 | 不可 |
| 削除と名前の変更 | 最初の版では不可 |
| 大きさ | 1ファイル 50 KB（`read_file` と同じ）、10ファイル、合計 200 KB まで |

パスは大文字と小文字を区別せずに調べ、`..`、空の要素、`\`、制御文字を拒否します。この表は、使う側の入力で厳しくすることだけを認めます。

この表は危険をなくすものではありません。許可した `.ts` や `.sh` も、CI やマージ後に実行されます。最後の防御は、人による差分の確認です。

このリポジトリでは、エージェントのコードを `.github/` の外へ移す計画があります。移した後は、そのディレクトリと `proofs/` も書き込み不可に加えます。

## テストの実行と CI

agent にはテストを実行させません。変更後のコードは信頼できず、同じ job で動かすと、Claude の認証情報と GitHub token を読まれるおそれがあります。GitHub が用意する Linux の runner では `sudo` をパスワードなしで使えるため、同じ job の中でユーザーを分けるだけでは隔離になりません。

代わりに、PR の CI を使います。

- `GITHUB_TOKEN` で作った PR の CI は、**承認待ち**の状態で作られます。書き込み権限のある人が PR の「Approve workflows to run」を押すと動きます。以前のように「まったく起動しない」わけではありません。
- `GITHUB_TOKEN` による push では、`push` の workflow は起動しません。ruleset で必須にした workflow も、この token による event では動きません。
- 承認なしで CI を動かすには、GitHub App の token か personal access token が要ります。管理する secret が増え、差分を見る前にコードが動くので、勧めません。

**GitHub Actions 以外の連携は、この承認の対象ではありません。** このリポジトリでは Cloudflare Workers Builds が、ブランチへの push を受けて、Cloudflare の token がある環境で `docs/site` を build します（[preview と fork](publishing.md#preview-と-fork)）。agent が `docs/site` の設定を変えると、人が差分を見る前にそのコードが動くおそれがあります。導入の前に、`claude/` で始まるブランチの preview を止めます。使う側にも、同じ確認を案内します。

将来テストを実行させる場合は、secret と書き込み権限のない3つ目の job に分け、その出力も信頼しないデータとして扱います。

## 人が確認する時点

1. **起動:** 所有者が comment で依頼します。
2. **CI の前:** 所有者が draft PR の差分を読み、CI を承認します。
3. **マージ:** 所有者だけが行います。ハーネスは自動マージを有効にしません。

ブランチを作る前にも確認したい場合は、書き込む job に environment の required reviewers を付ける方法があります。Free、Pro、Team プランでは public リポジトリでしか使えません。PR の確認と重なるので、既定にはしません。

## 失敗時の後始末

| 失敗した時点 | 残るもの | 対応 |
| --- | --- | --- |
| 検証 | なし | 拒否した理由を固定の文で comment する |
| commit の作成まで | どのブランチからも参照されない object | 何もしない |
| PR の作成 | 新しいブランチ | 先頭が自分の commit のままなら削除する |
| label の付与 | PR とブランチ | 今と同じく PR を閉じ、失敗を報告する。ブランチは残し、名前を伝える |
| 強制終了、後始末の失敗 | ブランチか PR | 自動では直せない。名前の規則で見つけ、手で消す |

一連の処理は atomic ではありません。再実行では試行回数が変わるので、残ったブランチとは衝突しません。

## 導入

案 C は job が2つ要るので、今の composite action 1つでは提供できません。次の2つの形があります。

- **reusable workflow（推奨）:** 使う側の job は1つのままで、`steps:` が `uses:` に変わります。job ごとの権限は、ハーネス側の workflow が絞ります。
- **action を2つ:** 使う側が2つの job と、その受け渡しを書きます。権限の分け方が使う側のファイルに見えますが、書き間違えやすくなります。

```yaml
# 案。まだ動きません。
jobs:
  claude:
    if: github.event.comment.user.login == github.repository_owner
    permissions:
      contents: write
      issues: write
      pull-requests: write
    uses: UtakataKyosui/claude-sdk-harness/.github/workflows/implement.yml@v2
    secrets:
      anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
```

どの形でも `v2` にします（[版の指定](distribution.md#版の指定)）。今の Action は、書き込みのない使い方のために残します。PR の作成には、今と同じく「Allow GitHub Actions to create and approve pull requests」の設定も要ります。

## AEL の不変条件への影響

| 不変条件 | 影響 |
| --- | --- |
| `owner_gate`、`gate_needs_no_packages` | 維持する。書き込む job にも適用する |
| `dispatch_output_is_role_only` | job 間で渡す値（提案の有無、基準の commit）を、固定の形式に限って加える |
| `tools_fit_role_and_job_permissions`、`mcp_allowlist_matches_defined_tools` | `propose_changes` を加える。`contents: write` は書き込む job で調べる |
| `one_claude_credential` | モデルの job だけに適用し、書き込む job には渡さないと明記する |
| `action_uses_only_its_own_files` | 維持する。案 B では崩れる |
| `own_workflow_permissions`、`ci_is_unprivileged` | reusable workflow を、権限を持つ3つ目の workflow として定義する |
| `run_metadata_excludes_sensitive_text` | 実行記録では維持する。変更案の artifact は別に定義する |
| `pr_label_failure_reported`、`trigger_marks_never_decide_the_run` | 維持する。処理を書き込む job へ移す |

新しく加える不変条件は3つです。書き込む job はモデルも依存パッケージも動かさないこと、作るのは新しい `claude/` ブランチだけであること、違反が1つでもあれば何も書かないことです。

## GitHub の仕様の確認状況

2026年12月26日に、GitHub Docs の原稿（[`github/docs`](https://github.com/github/docs/tree/4810584fb4e8cbac9a162cda0bdcad0b35de0dea) の commit `4810584`）で確かめました。公開中のページは、作業環境から開けなかったため見ていません。どの項目も、実際の GitHub Actions では動かしていません。

### 公式文書で確かめたこと

- `GITHUB_TOKEN` で作った PR の `opened`、`synchronize`、`reopened` は、承認待ちの run を作る。`push` は run を作らない（[GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token)）。ruleset の workflow も動かない（[ruleset の問題の解決](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/troubleshooting-rules)）。
- `permissions:` の `contents` の値は `read`、`write`、`none` だけで、ブランチの指定はない。`workflows` という項目もない（[workflow の構文](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions)）。
- ref の作成と更新、release の作成、[PR のマージ](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)は `Contents` の write で呼べる。[ref の API](https://docs.github.com/en/rest/git/refs) には `Workflows` の write も要る場合がある。
- reusable workflow は、呼ぶ側の権限を減らせるが増やせない（[reusable workflow](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations)）。その中の `$/` は、呼ぶ側ではなくハーネスのリポジトリを指す（[workflow の構文](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)）。
- job ごとに別の仮想マシンかコンテナで動く（[GitHub Actions の概要](https://docs.github.com/en/actions/get-started/understand-github-actions)）。Linux の runner は `sudo` をパスワードなしで使える（[runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)）。
- artifact は、サインインしていて、リポジトリを読める人なら取得できる（[artifact の取得](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)）。
- ruleset は、Free プランでは public リポジトリだけで使える（[ruleset の作成](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)）。

### 確かめられなかったこと

実装の前に、試験用のリポジトリで確かめます。

- 承認した CI に、リポジトリの secret と書き込み権限が渡るか。fork ではないので、渡る前提で設計する。
- すでにある名前で ref を作ったとき、必ず失敗するか。文書にあるのは 409 と 422 の一般的な説明だけだった。
- `.github/workflows/` を変える commit を `GITHUB_TOKEN` で書いたとき、必ず拒否されるか。利用者の報告では拒否されるが、文書に明記は見つからなかった。検証コードで先に拒否するので、設計はこれに頼らない。
- `contents: write` の有無を、何も作らずに調べられるか。
- `GITHUB_TOKEN` による push が、Cloudflare などの外部の連携を起動するか。起動する前提で設計する。

## 所有者が決めること

1. **書き込みの方式**
   - a. 案 C: job を分ける（推奨）
   - b. 案 A: 1つの job のまま。導入は簡単だが、SDK と同じ job に `contents: write` を渡す
   - c. 書き込みを加えない
2. **案 C の提供の形**
   - a. reusable workflow（推奨）
   - b. action を2つ
3. **PR の CI**
   - a. 差分を見てから手で承認する（推奨）
   - b. GitHub App の token で自動的に動かす
4. **書き込めるファイル**
   - a. 上の表のとおり、広く認めて危険なものを除く（推奨）
   - b. `docs/` など、使う側が入力で指定したディレクトリだけ。安全だが、設定が1つ増える
5. **このリポジトリの Cloudflare preview**
   - a. `claude/` ブランチでは止める（推奨）
   - b. すべてのブランチで止める
