---
title: 導入と配布
description: ほかのリポジトリから uses で呼ぶ手順、必要な権限と認証情報、版の指定と固定、リリースの作り方
---

ハーネスは1つの Action です。使う側のリポジトリに置くのは、ワークフローのファイル1つだけです。

> ほかのリポジトリからの呼び出しや API キーでの実行など、実際の GitHub Actions で確かめていない点があります。一覧と問題の知らせ方は [README の「未検証のこと」](https://github.com/UtakataKyosui/claude-sdk-harness#未検証のこと)にあります。

## 導入手順

1. 認証情報を、リポジトリの Settings > Secrets and variables > Actions に登録します。名前は `ANTHROPIC_API_KEY` か `CLAUDE_CODE_OAUTH_TOKEN` です（[どちらを使うか](#claude-の認証情報)）。
2. 次のファイルを、既定のブランチに `.github/workflows/claude.yml` として置きます。
3. PR を作らせる場合は、Settings > Actions > General の「Allow GitHub Actions to create and approve pull requests」を有効にします。
4. issue か PR に、リポジトリの所有者が comment を投稿します。

```yaml
name: Claude
on:
  issue_comment:
    types: [created]
permissions: {}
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
      - uses: UtakataKyosui/claude-sdk-harness@v1
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
```

comment の書き方は次のとおりです（[詳細](cli.md)）。

```text
@claude --role reviewer このissueの内容を1行でまとめて。
```

👀 が付けば起動しています。結果が投稿されると 👍、失敗すると 😕 が付きます。印が付かない場合や 😕 が付いた場合の調べ方は [README の「結果を確かめる」](https://github.com/UtakataKyosui/claude-sdk-harness#4-結果を確かめる)にあります。

## 権限

`permissions:` で許可した範囲に合わせて、Claude が使える道具が減ります。必須なのは、結果を投稿するための `issues: write` だけです。tool ごとに必要な権限は[エージェントの役割](roles.md#権限に応じた-tool)にあります。

どの役割も、同じ job の1つの GitHub token を使います。役割ごとに token の権限も分けたい場合は、job を2つに分け、`roles` で割り当てます。担当でない役割の comment では、その job は何もせず正常に終わります。

```yaml
jobs:
  review:
    if: github.event.comment.user.login == github.repository_owner
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      contents: read
      issues: write
      pull-requests: read
    steps:
      - uses: UtakataKyosui/claude-sdk-harness@v1
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          roles: reviewer,designer,architect
  build:
    if: github.event.comment.user.login == github.repository_owner
    runs-on: ubuntu-latest
    timeout-minutes: 30
    permissions:
      contents: read
      issues: write
      pull-requests: write
    steps:
      - uses: UtakataKyosui/claude-sdk-harness@v1
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          roles: implementation,maintainer
```

入力の一覧は[アーキテクチャ](architecture.md#入力)にあります。

## Claude の認証情報

どちらか1つだけを渡します。両方を渡すと止まります。

- **API キー（`anthropic_api_key`）:** ほかの人が作ったこの Action を使う場合は、こちらを使ってください。Anthropic のドキュメントは、第三者の製品で claude.ai のログインや利用枠を提供することを、事前の承認なしには認めていません。料金は、キーを登録した人の API の利用としてかかります。
- **サブスクリプションの token（`claude_code_oauth_token`）:** 自分で管理しているハーネスを、自分のリポジトリで使うためのものです。`claude setup-token` で作ります。

使われるのは、呼んだリポジトリの認証情報、GitHub の権限、Actions の実行時間です。ハーネスの作者の認証情報やリポジトリには届きません。

## 使う前に知っておくこと

- **起動できるのは所有者だけです。** organization のリポジトリでは動きません（[理由](dispatcher.md#organization-repository-の制限)）。
- **書き込める人が所有者だけのリポジトリで使ってください。** リポジトリに書き込める人は、別のワークフローを作って secret を読み出せます。これは GitHub の仕様で、この Action では防げません。
- **Action だけを置いた job で使ってください。** 同じ job の前の step は、Action が動く環境を変えられます。
- **issue や PR の文章に、Claude への指示が仕込まれることがあります。** 道具を絞っていますが、不要な issue や PR が作られる可能性は残ります。
- **この Action は、ファイルを変更できません。** PR は、すでにあるブランチから作るだけです。Claude に変更を書かせるには、別の権限で動く [`implement.yml`](implementation-design.md#導入)を使います（未リリース）。
- **渡る会話は、同じ issue か PR（`implement.yml` が作った PR では元の Issue も）の、所有者の comment と Claude の答えだけです。** ほかの人の comment は渡しません。件数の上限や見分け方の限界は[過去の comment](dispatcher.md#過去の-comment)にあります。

## 版の指定

- **`@v1`:** v1 系の最新版を自動で受け取ります。ハーネスの作者が自分のリポジトリで使うときの指定です。
- **固定:** 中身が知らないうちに変わらないよう、ほかの人には固定を勧めます。`uses:` に commit SHA を書くか、[lockfile](https://docs.github.com/en/actions/how-tos/secure-your-work/lock-workflow-dependencies) を使います。どちらも Dependabot で更新 PR を作れます。

```yaml
- uses: UtakataKyosui/claude-sdk-harness@<commit SHA> # v1.0.0
```

`v2` にするのは、使う側のファイルの書き換えが要る変更です。必要な権限、入力の名前、comment の書式の変更が当たります。書き込む道具を足すときも `v2` にします。広い権限をすでに許可しているリポジトリで、更新だけで Claude にできることが増えるのを防ぐためです。

## リリースの作り方（ハーネスの管理者向け）

1. リリースの前に、リポジトリの Settings > General の Releases で「Enable release immutability」を有効にします。有効にする前のリリースには効きません。あわせて Settings > Rules > Rulesets で、`v*` タグの更新と削除を自分だけに限ります。
2. `main` の検査が成功していることと、このリポジトリの issue に comment して結果が返ることを確かめます。確かめた点は README の「未検証のこと」から消します。
3. `v1.0.0` のように版ごとのリリースを作ります。
4. `v1` タグを同じ commit に動かします。`v1` はリリースに結び付けません。結び付けると動かせなくなります。
5. README の「版の固定」の例を、新しい版の commit SHA と番号に変えます。

GitHub Marketplace には載せていません。載せなくても `uses:` で呼べます。

## ライセンス

このリポジトリのコードは MIT、取り込んだ pstack スキルも MIT です。それぞれの著作権表示とライセンスを保持します。Claude Agent SDK の README は [Anthropic Commercial Terms](https://www.anthropic.com/legal/commercial-terms) を参照しています。`agent/package.json` は依存関係を管理するための非公開パッケージで、npm では配布しません。
