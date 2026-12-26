# claude-sdk-harness

GitHub の issue や PR に comment すると、指定した役割の Claude が答える GitHub Action です。起動できるのは、リポジトリの所有者だけです。

```text
@claude --role reviewer このissueの内容を1行でまとめて。
```

## 使えるリポジトリと、できないこと

- **個人アカウントのリポジトリで使います。** organization のリポジトリでは動きません。
- **書き込める人が所有者だけのリポジトリに限ってください。** ほかに書き込める人がいると、その人は別のワークフローで認証情報を読み出せます。
- **できるのは、答えることと、issue や PR を作ることです。** 差分の行への review comment はできません。PR は、すでにあるブランチから作ります。Claude の変更案を draft PR にし、その PR に修正を足せる [`implement.yml`](docs/site/docs/implementation-design.md) もありますが、未リリースで、実際の GitHub Actions では未検証です。
- **覚えているのは、同じ issue か PR の会話だけです。** `implement.yml` が作った PR では、元の Issue の会話も渡ります。Claude に渡るのは、題名と本文、起動した comment、それより前の所有者の comment と Claude の答えです。渡すのは新しいものから20件までで、投稿後に編集した comment とほかの人の comment は渡しません（[詳細](docs/site/docs/dispatcher.md#過去の-comment)）。
- **読めるファイルは限られます。** 既定のブランチにある 50 KB までのコードや文書を読めます。`.json`、名前が `.` で始まるファイル、名前に `token` や `secret` などを含むファイルは読めません。PR では、これに加えて、その PR の変更後のファイルも同じ制限で読めます。`reviewer` は差分も読めます。名前のために渡さなかったファイルや、読まなかった差分の一覧があれば、結果 comment の最後に書きます。
- **依頼のたびに費用がかかります。** Claude の利用（API の料金か、サブスクリプションの利用枠）と、GitHub Actions の実行時間を使います。

issue や PR の文章に、Claude への指示が仕込まれることもあります。その対策と残る危険は[使う前に知っておくこと](docs/site/docs/distribution.md#使う前に知っておくこと)にあります。

## 使い方

### 1. 認証情報を登録する

次のどちらか1つを、使うリポジトリの Settings > Secrets and variables > Actions で「New repository secret」から登録します。両方をワークフローに渡すと止まります。

| 使う人 | secret の名前 | 値の作り方 |
| --- | --- | --- |
| この Action を使う人 | `ANTHROPIC_API_KEY` | [Claude Console](https://platform.claude.com) で API キーを作る |
| このハーネスの管理者が、自分のリポジトリで使う場合 | `CLAUDE_CODE_OAUTH_TOKEN` | 手元で `claude setup-token` を実行する。有効期間は1年 |

使い分ける理由は[認証情報の説明](docs/site/docs/distribution.md#claude-の認証情報)にあります。

### 2. ワークフローを置く

次の内容を `.github/workflows/claude.yml` として、**既定のブランチ**に置きます。ほかのブランチに置いただけでは動きません。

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

- **サブスクリプションの token を使う場合:** 最後の行を `claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}` に替えます。
- **版の固定:** `@v1` は v1 系の最新版を自動で受け取ります。管理者以外の人には、中身が知らないうちに変わらないように、次のような commit SHA での固定を勧めます（[版の指定](docs/site/docs/distribution.md#版の指定)）。

  ```yaml
  - uses: UtakataKyosui/claude-sdk-harness@179837ff84d81ed951c56c886ad0bf4e805b605e # v1.0.0
  ```

- **PR を作らせる場合:** Settings > Actions > General の「Allow GitHub Actions to create and approve pull requests」も有効にします。

### 3. comment を投稿する

issue か PR の会話欄に、所有者本人が新しい comment を投稿します。書式は次のとおりで、`@claude` を先頭に、`--role` をその次に書きます。依頼は複数行でもかまいません。

```text
@claude --role <役割> <依頼>
```

役割は5つです。どの役割も、コードを読み、頼まれれば issue を作れます。

| 役割 | 向いている依頼 | その役割だけでできること |
| --- | --- | --- |
| `reviewer` | 変更のレビュー、内容の要約 | PR に comment すると、その PR の差分を読める |
| `designer` | 解決策の設計 | なし |
| `architect` | 構成の評価、実装案の比較 | なし |
| `implementation` | 変更案の作成、PR の作成 | すでにあるブランチから PR を作れる（`maintainer` も可） |
| `maintainer` | 文書や issue の整理、PR の作成 | すでにあるブランチから PR を作れる（`implementation` も可） |

そのまま使える例です。`reviewer` は PR に、ほかは issue に投稿します。`feature/login` は自分のブランチ名に替えてください。

```text
@claude --role reviewer このPRの差分をレビューして、直したほうがよい点を重要な順に挙げて。
```

```text
@claude --role designer このissueの解決策を2案考え、利点と欠点を比べて。
```

```text
@claude --role architect このissueに対応する実装案を作り、影響するファイルと進める順番を示して。
```

```text
@claude --role implementation feature/login ブランチから main への PR を作って。説明はこのissueをもとに書いて。
```

```text
@claude --role maintainer README.md を読み、分かりにくい点を1つの新しいissueにまとめて。
```

### 4. 結果を確かめる

結果は、同じ issue か PR に新しい comment として届きます。起動した comment には、進み具合の印が付きます。

| 印 | 意味 |
| --- | --- |
| 👀 | 依頼を受け付けた |
| 👍 | 結果を投稿した |
| 😕 | 失敗した。結果は投稿されない。やり取りか費用の上限で止まったときだけは、途中までの内容が「未完了」として届く |

**😕 が付いたとき**は、再実行する前に Actions の Summary と実行記録 artifact を確認してください。すでに作成された Issue・PR の番号とラベル・クローズの確認状態を記録します。通信が切れ、作成 API の応答自体が届かなかった場合は番号を記録できないため、GitHub 上でも重複がないか確認してください。

Actions タブでその実行を開くと、理由が1行で表示されます。よくあるのは次の4つです。ほかの表示は[失敗理由の一覧](docs/site/docs/dispatcher.md#失敗理由の表示)にあります。

| 表示に含まれる語 | 直し方 |
| --- | --- |
| `No Claude credential is set` | secret の名前と、ワークフローの `with:` を確かめる |
| `authentication_failed` | API キーか token を作り直して、secret に登録し直す |
| `rate_limit` | Claude の利用上限が戻ってから、もう一度頼む |
| `error_max_turns` | 答えが出る前に、やり取りの上限に達している。依頼を小さく分けるか、`max_turns` を増やす |

**何も付かないとき**は、Actions タブの「Claude」の実行を見ます。

- **実行がない:** ワークフローが既定のブランチにあるかを確かめます。comment の編集や、差分の行に付けた comment では起動しません。
- **実行が skipped になっている:** comment の作者が、リポジトリの所有者ではありません。
- **実行は成功している:** comment の書式、役割の綴り、`roles` の設定を確かめます。AI アシスタントなどの GitHub App が所有者の名前で投稿した comment も、ここで止まります。
- **実行が失敗している:** 表示された理由を確かめます。`issues: write` がないと、印も結果も付けられません。

## 設定を変える

`with:` に書く入力で変えます。設定ファイルはありません。

| 入力 | 内容 | 既定 |
| --- | --- | --- |
| `anthropic_api_key` | API キー。token とどちらか1つだけ渡す | なし |
| `claude_code_oauth_token` | サブスクリプションの token。API キーとどちらか1つだけ渡す | なし |
| `roles` | 使える役割。カンマ区切り | 5つすべて |
| `model` | 全役割で使う model | `claude-sonnet-5-6` |
| `effort` | 考える深さ。`low`、`medium`、`high`、`xhigh`、`max` のどれか | `medium` |
| `max_turns` | Claude とのやり取りの上限。1から100の整数で、全役割に効く | `reviewer` と `architect` は 16、ほかは 12 |
| `max_budget_usd` | 1回の依頼にかける費用の上限（USD）。0より大きく1000以下 | なし |
| `github_token` | GitHub API に使う token | その job の `GITHUB_TOKEN` |

`max_budget_usd` は、Claude Agent SDK の見積もりで判断します。請求額とは一致しないことがあり、上限を少し超えてから止まることもあります。サブスクリプションの token で使う場合も、同じ見積もりで止まります。実際に請求される金額や、残りの利用枠を表す値ではありません。

たとえば、レビューと設計だけを、より深く考えさせて使う場合は次のように書きます。

```yaml
        with:
          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}
          roles: reviewer,designer
          effort: high
```

Claude が使える道具は、ワークフローの `permissions:` で減らせます。足りない権限があると、使えなかった道具を結果の最後に書きます。

| 権限 | 使い道 |
| --- | --- |
| `issues: write` | 必須。結果の投稿、印、issue の作成 |
| `contents: read` | コードの読み取りと検索、PR の作成 |
| `pull-requests: write` | PR の作成。差分を読むだけなら `read` で足りる |

役割ごとに権限を分ける方法は[導入と配布](docs/site/docs/distribution.md#権限)に、comment の書式の詳細は [CLI と起動方法](docs/site/docs/cli.md#issue-comment-から-agent-を起動)にあります。

## 未検証のこと

2026年12月26日に、このリポジトリの issue への comment で、起動、ファイルの読み取り、結果の投稿、👀 と 👍 の印、実行記録の保存まで動くことを確かめました。使ったのは `reviewer` と `architect`、認証情報はサブスクリプションの token です。次の点は、実際の GitHub Actions でまだ確かめていません。

- **ほかのリポジトリからの呼び出し:** `uses: UtakataKyosui/claude-sdk-harness@v1` での実行。
- **API キーでの実行:** `anthropic_api_key` を渡した場合の動作。
- **PR への comment:** 変更内容と変更後のファイルの読み取り（fork からの PR を含む）と、結果の投稿。`pull-requests: write` だけでも投稿できるかは分からないので、手順どおりに `issues: write` を許可してください。
- **ファイルの読み取り以外の道具:** コード検索、issue や PR の作成。
- **`implementation`、`maintainer`、`designer` の役割:** `pull-requests: write` の権限の判定も含みます。判定が外れると、PR を作る道具が使えません。
- **既定と違う設定:** `roles`、`model`、`effort`、`max_turns`、`max_budget_usd` を渡した場合の動作。
- **権限が足りないときの動作:** 使えない道具の案内と、`issues: write` がない場合に Claude を呼ばずに止まること。
- **`implement.yml`:** 変更案の受け渡し、ブランチと draft PR の作成、その PR の更新、CI の承認待ちを含むすべての動作。
- **失敗したときの 😕:** 印を付ける処理はテストだけで確かめています。
- **上限で止まったときの動作:** 途中までの内容の投稿と、費用、やり取りの回数、所要時間の記録。
- **過去の comment を踏まえた答え:** 前回の答えと所有者の comment が渡ること。取得と選別はテストだけで確かめています。
- **所有者以外による再実行の拒否:** 別のアカウントでの再実行。

うまく動かないときは、[Issue](https://github.com/UtakataKyosui/claude-sdk-harness/issues/new) で知らせてください。Actions のログのエラー、ワークフローの `permissions:` と `with:`、使った comment があると原因を調べやすくなります。token や API キーの値は書かないでください。

## ドキュメント

[ドキュメントサイト](https://claude-sdk-harness.utakata.workers.dev)で、設計と運用の詳しい説明を読めます。実装済みの機能と今後の設計案は区別して書いています。

サイトは `docs/site` を [Blume](https://useblume.dev/) で構築したもので、`main` に入ると更新されます。手元で動かすには Node.js 22.19 以上が必要です。

```sh
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

サイトを検証するには `corepack pnpm --dir docs/site build` と `corepack pnpm --dir docs/site run doctor` を実行します。

## Nix 開発環境

`flake.nix` と `flake.lock` は開発シェル用の Node.js 環境を固定します。Nix がインストール済みなら `nix develop` で入れます。`proofs/` の検査に使う Lean 4 は、別のシェル `nix develop .#lean` に分けています。Nix がない環境では Node.js 22.19 以上、Corepack、pnpm 9.15.4 を使ってください。プロジェクト独自の Nix binary cache はありません。Nix の substituter（標準では `cache.nixos.org`）は利用者の Nix 設定に依存します。GitHub Actions では、CI の Lean の検査だけが Nix を使います。lock の更新手順と validation コマンドは [`docs/site/docs/nix.md`](docs/site/docs/nix.md) に記載しています。

## 状態と責任範囲

ハーネス全体が、リポジトリ直下の `action.yml` で定義した1つの Action です。コードは非公開パッケージ `agent` にあり、役割、model、effort は Action の入力で渡します。Claude が使える道具は、呼ぶ側の job が `permissions:` で許可した範囲に合わせて減ります（[構成と入力](docs/site/docs/architecture.md)）。実行入口は owner-authored issue comment のみで、GitHub App が owner の名前で投稿した comment と、owner 以外による再実行は拒否します。現行の owner-login 完全一致条件では organization-owned repository を通常の個人コメントで起動できません。Mastra/Claude Agent SDK runner は限定された GitHub MCP tools を使い、結果を元 issue/PR の通常コメントとして投稿します。inline review comment は未提供です。ファイルの変更は、`implement.yml` の別の job だけが行います（[詳細](docs/site/docs/implementation-design.md)）。アーキテクチャ境界と不変条件は `.ael/` の [AEL](https://github.com/0xff-ai/ael) 仕様で検査でき（`AEL_NO_DAEMON=1 npx -y @0xff-ai/ael@0.2.0 check --strict --depth`、詳細は [docs](docs/site/docs/ael.md)）、Action からは呼ばれません。`proofs/` の Lean 4 project は、command parser と owner 認可 gate をモデル化して証明し、TypeScript との differential test を持ちます（`cd proofs && nix develop ..#lean -c lake build`、詳細は [docs](docs/site/docs/lean.md)）。証明の対象はモデルで、実装そのものではありません。これも Action からは呼ばれず、agent が Lean を操作する連携は未実装です。テスト、型チェック、AEL、Lean、ドキュメントの検査は、PR と `main` への push で `ci.yml` が実行します（[docs](docs/site/docs/ci.md)）。詳細と受け入れ条件は [親 Issue #2](https://github.com/UtakataKyosui/claude-sdk-harness/issues/2) とその子 Issue を参照してください。

## ドキュメント開発

```sh
nix develop # 任意。flake で固定した Node.js を使用
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

概要は [`docs/site/docs/index.mdx`](docs/site/docs/index.mdx) から読めます。
