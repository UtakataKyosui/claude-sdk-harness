---
title: implementation の書き込み
description: implementation の変更案を別の job が検証して draft PR にする仕組み、導入、書き込みの制限、採用しなかった案
---

> **実装済みですが、実際の GitHub Actions ではまだ動かしていません。** 確かめたのはテストだけです。このリポジトリでも有効にしていません。`v2` のリリースもまだです。

reusable workflow の `implement.yml` を呼ぶと、`implementation` がファイルの変更を提案できます。モデルを動かす job は変更案を出すだけにし、別の job がモデルを使わずに検証して、新しいブランチと draft PR を作ります。テストは agent に実行させず、PR の CI に任せます。

## 前提

- 起動できるのは所有者だけですが、issue、PR、リポジトリの文章は信頼しません。モデルは仕込まれた指示に従うことがあると考えます。
- モデルに shell とローカルのファイルは渡していません。使えるのは、範囲を絞った GitHub の tool だけです。Claude のプロセスに GitHub token は渡しません。
- ただし、token を持つ runner は、Claude Agent SDK や依存パッケージと同じ job で動きます。ここが侵害されると、token の権限をすべて使われます。
- `contents: write` はブランチ単位に絞れません。既存ブランチの更新、PR のマージ、release の作成にも使える権限です。「新しいブランチだけ」という制限は、token ではなくコードと ruleset で守ります。

## 案の比較（採用は C）

| | A. 同じ job で API から commit | B. checkout して編集 | C. job を分ける（採用） |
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

1. **モデルの job:** 今と同じ gate を通り、既定ブランチの先頭の commit を基準として記録します。モデルは tool `propose_changes` に、ファイルのパス、変更後の全文、PR の題名と説明を渡します。tool は書き込む job と同じ検査をし、違反があればモデルに返します。すでにあるファイルは、その run で `read_file` で読んでいなければ拒否します。通った案は artifact になります。何も提案しないか、往復や費用の上限で止まった場合、書き込む job は動きません。
2. **書き込む job:** event と API で、所有者の comment かを最初から確かめ直します。基準の commit が既定ブランチに含まれることも確かめます。artifact は信頼せず、[書き込みの制限](#書き込みの制限)をすべて検査します。1つでも違反があれば、一部だけを書かずに全体を拒否します。
3. issue からの依頼では、基準の commit の上に、tree、commit、新しいブランチ、draft PR の順に作り、`Agent Generated` label を付けます。PR からの依頼では、基準は PR の先頭の commit で、[同じ PR に commit を足します](update-design.md)。
4. 結果を comment し、起動した comment に 👍 か 😕 を付けます。変更案があるときの 👍 は、PR ができたことを示します。

patch ではなく全文を渡すのは、patch の適用に失敗したりずれたりしないようにするためです。その代わり、変更できるのは全文を読めるファイルに限られます。

artifact には変更案の全文が入ります。public リポジトリでは、サインインした人ならだれでも取得できるので、token の形をした文字列を含む案は artifact に書く前に拒否します。実行記録とは別の artifact `claude-proposal` にし、1日で消えます。

## 書き込みの制限

### ブランチ

- 名前はコードが決めます（`claude/issue-<番号>-<run id>-<試行回数>`）。モデルは名前も基準も指定できません。
- issue からの依頼では、ref は新規作成の API だけを使います。同じ名前があれば失敗にします。
- PR からの依頼では、この job が作った draft PR のブランチだけを、強制せずに commit 1つ分進めます（[条件](update-design.md#案-a-の条件)）。それ以外の既存のブランチは変えません。
- PR の base は既定ブランチに固定します。マージ、release、タグの操作は実装しません。
- 導入の前に、既定ブランチと、配布に使うタグを ruleset で守ってください。コードの不具合に備える、2つ目の防御です。

### ファイル

| 対象 | 扱い |
| --- | --- |
| 拡張子 | `read_file` で読める拡張子だけ |
| `.` で始まるファイルとディレクトリ（`.github/`、`.ael/` を含む） | 不可 |
| `action.yml`、`action.yaml`（どの階層でも） | 不可 |
| 名前に `secret`、`credential`、`token`、`password`、`.env` を含むパス | 不可。ディレクトリ名も調べる |
| lockfile（`pnpm-lock.yaml` など）、`CLAUDE.md`、`AGENTS.md` | 不可。依存パッケージや、ほかの AI の動作を変えるため |
| symlink、submodule、実行権限の変更 | 不可 |
| 削除と名前の変更 | 不可 |
| 大きさ | 1ファイル 50 KB（`read_file` と同じ）、10ファイル、合計 200 KB まで |
| 中身 | UTF-8 のテキストだけ。token の形をした文字列を含むものは不可 |

パスは大文字と小文字を区別せずに調べ、`..`、空の要素、`\`、制御文字を拒否します。使う側は、入力 `protected_paths` でこの表を厳しくすることだけができます。拒否の理由には、パスではなく「File 2」のような順番を書きます。パスはモデルの出力で、公開のログに出さないためです。

この表は危険をなくすものではありません。許可した `.ts` や `.sh` も、CI やマージ後に実行されます。最後の防御は、人による差分の確認です。

このリポジトリで有効にするときは、ハーネス自身を守るため、`protected_paths` に `agent` と `proofs` を指定します。

## テストの実行と CI

agent にはテストを実行させません。変更後のコードは信頼できず、同じ job で動かすと、Claude の認証情報と GitHub token を読まれるおそれがあります。GitHub が用意する Linux の runner では `sudo` をパスワードなしで使えるため、同じ job の中でユーザーを分けるだけでは隔離になりません。

代わりに、PR の CI を使います。

- `GITHUB_TOKEN` で作った PR の CI は、**承認待ち**の状態で作られます。書き込み権限のある人が PR の「Approve workflows to run」を押すと動きます。以前のように「まったく起動しない」わけではありません。
- `GITHUB_TOKEN` による push では、`push` の workflow は起動しません。ruleset で必須にした workflow も、この token による event では動きません。
- 承認なしで CI を動かすには、GitHub App の token か personal access token が要ります。管理する secret が増え、差分を見る前にコードが動くので、勧めません。

**GitHub Actions 以外の連携は、この承認の対象ではありません。** このリポジトリでは Cloudflare Workers Builds が、ブランチへの push を受けて、Cloudflare の token がある環境で `docs/site` を build します（[preview と fork](publishing.md#preview-と-fork)）。agent が `docs/site` の設定を変えると、人が差分を見る前にそのコードが動くおそれがあります。同じような連携がある場合は、導入の前に、`claude/` で始まるブランチの build を止めてください。Workers Builds ではブランチを選んで止められないので、[preview をすべて止めます](publishing.md#preview-を止める)。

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
| commit の作成まで（変更がない場合を含む） | どのブランチからも参照されない object | 何もしない |
| ref の作成 | ブランチが作られた可能性 | 作成成功が確認できなければ削除しない。名前を comment する |
| PR の作成 | 新しいブランチ、場合によっては PR | ref 作成の成功が確認でき、PR 作成が明示的に拒否された場合（400、401、403、404）だけ、先頭が自分の commit のままなら削除を試みる。通信切断、429、422、5xx などでは PR が残っている可能性があるため削除せず、名前を comment する |
| label の付与 | PR とブランチ | 今と同じく PR を閉じ、失敗を報告する。ブランチは残し、名前を伝える |
| 強制終了、後始末の失敗 | ブランチか PR | 自動では直せない。名前の規則で見つけ、手で消す |

一連の処理は atomic ではありません。再実行では試行回数が変わるので、残ったブランチとは衝突しません。

## 導入

job が2つ要るので、composite action ではなく reusable workflow で提供します。job ごとの権限は、ハーネス側の workflow が絞ります。動くのは `implementation` だけです。ほかの役割には、今までの Action を別の job で使います。

`v2` のリリースまでは、`@v2` を commit SHA に置き換えないと動きません。

```yaml
jobs:
  claude:
    if: github.event.comment.user.login == github.repository_owner
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      contents: read
      issues: write
      pull-requests: write
    steps:
      - uses: UtakataKyosui/claude-sdk-harness@v2
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          roles: reviewer,designer,architect,maintainer
  implement:
    if: github.event.comment.user.login == github.repository_owner
    permissions:
      contents: write
      issues: write
      pull-requests: write
    uses: UtakataKyosui/claude-sdk-harness/.github/workflows/implement.yml@v2
    with:
      protected_paths: infra,docs/legal.md
    secrets:
      anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
```

- **入力:** `protected_paths` は、変更させないファイルとディレクトリです。リポジトリ直下からのパスをカンマで区切ります。`*` は使えません。省略できます。`model`、`effort`、`max_turns`、`max_budget_usd` は [Action の入力](architecture.md#入力)と同じです。
- **必要な設定:** 「Allow GitHub Actions to create and approve pull requests」を有効にします。
- **使えないリポジトリ:** draft PR に対応していないリポジトリ（プランによっては private リポジトリ）では、PR の作成に失敗します。
- **PR での修正の依頼:** 作った PR で `implementation` に続きを頼むと、元の Issue の会話も渡ります（[詳細](dispatcher.md#issue-から作った-pr)）。PR が draft の間は、同じ PR に commit を1つ足します（[条件](update-design.md)）。人が作った PR は変更できません。
- **既存ブランチからの PR:** この workflow の `implementation` は、すでにあるブランチから PR を作れません。それには `maintainer` を使います。

使う側の権限と書き方が変わるので `v2` にします（[版の指定](distribution.md#版の指定)）。Action だけを使う場合、今までの書き方はそのまま動き、ファイルは変更できません。

## AEL の不変条件

[AEL](ael.md) で機械的に検査します。書き込みのために加えたのは次の3つです。

| 不変条件 | 内容 |
| --- | --- |
| `writing_job_is_separate` | 書き込む job はモデルも依存パッケージも動かさず、Claude の認証情報を受け取らない |
| `only_own_claude_branches` | 作るのは新しい `claude/` ブランチと draft PR だけ。進めるのは、この job が作った draft PR のブランチだけ |
| `proposal_is_checked_as_a_whole` | 違反が1つでもあれば、変更を何も書かない |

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

有効にする前に、試験用のリポジトリで確かめます。

- 承認した CI に、リポジトリの secret と書き込み権限が渡るか。fork ではないので、渡る前提で設計する。
- すでにある名前で ref を作ったとき、必ず失敗するか。文書にあるのは 409 と 422 の一般的な説明だけだった。
- `.github/workflows/` を変える commit を `GITHUB_TOKEN` で書いたとき、必ず拒否されるか。利用者の報告では拒否されるが、文書に明記は見つからなかった。検証コードで先に拒否するので、設計はこれに頼らない。
- 呼ぶ側の job の権限が足りないとき、reusable workflow が始まる前に止まるか。止まる前提で、書き込む job は権限を事前に調べない。
- `GITHUB_TOKEN` による push が、Cloudflare などの外部の連携を起動するか。起動する前提で設計する。

## 決めたこと

2026年12月26日に、所有者が案 C を選びました。細かい点は推奨案に沿っています。

| 項目 | 決めた内容 |
| --- | --- |
| 書き込みの方式 | 案 C: job を分ける |
| 提供の形 | reusable workflow |
| PR の CI | 差分を見てから手で承認する |
| 書き込めるファイル | 広く認めて危険なものを除く。`protected_paths` でさらに狭められる |
| このリポジトリの Cloudflare preview | すべてのブランチで止める（[手順](publishing.md#preview-を止める)）。`claude/` ブランチだけを止める設定は Workers Builds にない。止めるまで、このリポジトリでは有効にしない |


## 実環境での受け入れ確認（#40・#42）

本番リポジトリでは有効化せず、外部の自動 build や deployment を連携していない、所有者だけが書き込める試験用リポジトリで確認します。draft PR 対応のプランを使用してください。試験用リポジトリには README、手動確認用の小さな Markdown ファイル、および `pull_request` で動く read-only CI を置きます。

1. 上の呼び出し例の `@v2` を試験する commit SHA に置き換え、既定ブランチに置きます。Claude の認証情報は試験用リポジトリの Actions secret として設定し、PR 作成を許可します。実行は有料または利用枠を消費するので、`max_turns: "8"` と `max_budget_usd: "0.50"` から開始し、終了理由を確認します。費用は SDK の推定です。
2. 所有者本人が Issue に `@claude --role implementation README.md を読み、末尾に「初回確認」の一行を追加してください。` と投稿します。実行の propose と write の両方が成功し、新しい `claude/issue-...` ブランチと Agent Generated ラベル付き draft PR が1つできること、既定ブランチの先頭が変わらないこと、CI が承認待ちであることを確認します。
3. 差分を確認して CI を承認し、テストが成功することを確認します。PR は draft のままにします。
4. 同じ PR に、所有者本人が `@claude --role implementation README.md の「初回確認」を「更新確認」に変更してください。` と投稿します。PR 番号とブランチ名が同じで commit が1つだけ増え、親 SHA が更新前の head と一致し、CI が再び承認待ちになることを確認します。
5. 人が作った別の draft PR、Ready for review にした PR、および保護パスを対象にした依頼では書き込みが拒否されることを確認します。各 PR の head と既定ブランチの SHA を前後で比較します。並行更新の拒否は `proposal.test.ts` でも確認します。
6. この表に実行結果を記録してから #40 と #42 を閉じます。承認なしで CI が動いた場合は有効化しません。

| 確認日 | 検証 commit | 初回作成 run / PR | 更新 run / PR | CI の承認待ち（初回 / 更新） | 拒否の検証 | 結果 |
| --- | --- | --- | --- | --- | --- | --- |
| 未検証 | - | - | - | - | - | - |
