---
title: ドキュメントの公開
description: このサイトを Cloudflare Workers で公開する仕組み、Workers Builds の設定、手元での確認、preview と fork の扱い
---

このサイトは、`docs/site` の build 結果を Cloudflare Workers の静的ファイルとして公開します。Worker の名前は `claude-sdk-harness`、アドレスは `https://claude-sdk-harness.utakata.workers.dev` です。サーバーで動くコードはありません。

build と公開は、Cloudflare の [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) が行います。Cloudflare がこのリポジトリへの push を受け取って build するため、GitHub に Cloudflare の token を置きません。GitHub Actions から公開しないのは、[CI](ci.md) を secret と書き込み権限のない状態に保つためです。

| push 先 | 実行するコマンド | 結果 |
| --- | --- | --- |
| `main` | `npx wrangler deploy` | 公開中のサイトを更新する |
| ほかの branch | `npx wrangler preview` | branch ごとの preview を作る。公開中のサイトは変わらない |

## Workers Builds の設定

Cloudflare の dashboard で Worker の Settings > Build を開き、次の値にします。これらの値はリポジトリでは管理できません。

設定は、`main` を build する Production と、ほかの branch を build する Previews Base に分かれています。Root directory と Build command は、両方に設定してください。Previews Base の値は、branch を最初に push したときにその branch の preview へ写されます。後から変えた値は、それより前に作られた preview には反映されません。

| 項目 | 値 |
| --- | --- |
| Production branch | `main` |
| Root directory | `docs/site` |
| Build command | `pnpm run build` |
| Deploy command | `npx wrangler deploy` |
| Preview command | `npx wrangler preview` |
| Build watch paths（include） | `docs/site/*` |

依存パッケージは、Workers Builds が `docs/site` の lockfile から自動で入れます。pnpm の版は `package.json` の `packageManager`、Wrangler の版は `devDependencies` で決まります。Node.js は Workers Builds の既定の版を使います。

Build watch paths を設定すると、`docs/site` を変えない push では build が動かず、PR に `Workers Builds` の check も付きません。そのため、この check を必須 check にはしないでください。

## 設定ファイル

- `wrangler.jsonc`: Worker の名前と配信の設定です。名前は dashboard の Worker 名と一致させます。違うと build が失敗します。 このファイルがない branch では、Wrangler が自動設定を始め、`packages field missing or empty` で失敗します。自動設定が作る `pnpm-workspace.yaml` を、pnpm 9 が受け付けないためです。`main` を取り込むと直ります。
- `blume.config.ts` の `deployment.site`: canonical、sitemap、Open Graph 画像に使う公開先のアドレスです。Workers では Blume が自動で判定できないため、書いておきます。Worker の名前やドメインを変えるときは、ここも変えます。
- `blume.config.ts` の `i18n`: ページの言語を日本語にします。この指定がないと、検索が英数字だけを対象にし、日本語の語句では見つかりません。

Blume はページを `<route>/index.html` に書き出し、末尾に `/` のない URL へリンクします。`html_handling` を `drop-trailing-slash` にして、その URL をそのまま返します。末尾に `/` が付いた URL は、付かない URL へ 307 で移します。存在しない URL には、Blume の `404.html` を status 404 で返します。

## 手元で確認する

Cloudflare にログインせずに、公開時と同じ配信のしかたで確認できます。`docs/site` で実行してください。

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm run build
corepack pnpm exec wrangler dev
```

設定だけを確かめるには `corepack pnpm exec wrangler deploy --dry-run` を使います。何も公開しません。

## preview と fork

preview は、アドレスを知っていればだれでも開けます。検索エンジンには載らないように、Cloudflare が `noindex` を付けます。リポジトリもサイトも公開しているので、この設定のままにしています。

branch の build は、その branch のコードを、Worker を更新できる Cloudflare の token がある環境で実行します。このリポジトリに push できる人は、`main` に入る前のコードからでも、この token を使えるおそれがあります。push できる人を増やすときは、preview を続けるかを見直してください。

### preview を止める

[implementation の書き込み](implementation-design.md)をこのリポジトリで有効にする前に、preview の build を止めます。Claude が書いたコードが、人が差分を見る前に、この token がある環境で動くのを防ぐためです。

1. [Cloudflare の dashboard](https://dash.cloudflare.com/?to=/:account/workers-and-pages) で Workers & Pages を開き、`claude-sdk-harness` を選びます。
2. Settings > Build > Branch control を開きます。
3. 「Enable Preview Builds」のチェックを外し、保存します。

止まるのは `main` 以外のすべてのブランチです。[Workers Builds のドキュメント](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/)にあるのは全体の有効と無効だけで、`claude/*` のような指定はできません。`main` からの公開は続きます。PR の docs は CI の `Documentation build` が検査します。

### fork からの PR

fork からの PR は、fork 側のリポジトリへの push なので、Workers Builds の対象にならない見込みです。Cloudflare Pages のドキュメントには fork の PR では preview を作らないと書かれていますが、Workers Builds のドキュメントには fork についての記載がありません。このリポジトリでもまだ確かめていません。fork の PR では、CI の `Documentation build` が build を確認します。
