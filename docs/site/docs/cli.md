---
title: CLI と起動方法
description: Blume の利用コマンドと issue comment 経由の Agent 起動方法
---

## ドキュメントサイト (Blume)

Node.js 22.19 以上を用意し、リポジトリルートから実行します。

```sh
corepack prepare pnpm@9.15.4 --activate
corepack pnpm --dir docs/site install --frozen-lockfile
corepack pnpm --dir docs/site dev
```

Build と診断:

```sh
corepack pnpm --dir docs/site build
corepack pnpm --dir docs/site run doctor
```

`doctor` は pnpm の組み込みコマンドと名前が重なるため、`run` を付けて package script の `blume doctor` を実行します（`run` なしでは Blume の診断は実行されません）。Lockfile は `--frozen-lockfile` で固定します。lockfile を更新する場合は pnpm 9.15.4 で `corepack pnpm --dir docs/site install` を実行し、手で編集しません。

Nix を使う場合は `nix develop` で開発シェルに入ってから同じコマンドを実行します。Lean 4 はこのシェルに含まれません。Nix の固定範囲と lock 更新手順は [Nix](nix.md) を参照してください。

これらは `docs/site/package.json` の Blume `dev`、`build`、`doctor` scripts です。エージェント runner の起動コマンドではありません。

## Issue comment から Agent を起動

`agent/src/protocol.ts` が解析する形式:

```text
@claude --role <implementation|reviewer|designer|architect|maintainer> [--stack <id>] [--mcp <id1,id2,...>] <instruction>
```

- `--role` は必須で、最初の option でなければなりません。
- `--stack` は省略時 `pstack`。`--mcp` は省略時 `github` です。MCP は comma-separated ですが、現在設定されている MCP id は `github` のみです。
- option の重複・未知の option、空の instruction、未知の role は dispatcher が拒否します。このとき dispatcher は何も出力せずに正常終了するため、run は成功と表示され、返信は付きません。
- 設定にない stack/MCP を指定した場合や、role の実行中に失敗した場合は、返信は付かず、起動した comment に 😕 が付きます。理由は run のページに出ます（[失敗理由の表示](dispatcher.md#失敗理由の表示)）。
- 起動は owner-authored `issue_comment` `created` のみです。
- 認証条件は comment author login と `GITHUB_REPOSITORY_OWNER` の完全一致で、GitHub App 経由で投稿された comment と、owner 以外による再実行は拒否します。owner login の条件により、通常の個人アカウントでは organization-owned repository で起動できません。
- Dispatcher は選択した `role` だけを `GITHUB_OUTPUT` に書き、instruction text を output や shell command に渡しません。

Example:

```text
@claude --role reviewer --stack pstack --mcp github このPRをレビューして要点を説明してください。
```

読めるのは comment を付けた PR の差分だけです。レビューしたい PR に投稿してください。

## 実行入口と結果

Action の step が、次の3つを順に実行します。どれも Node.js の型除去の機能で TypeScript を直接実行します。Node.js 22.18 以上が必要です。

```sh
node agent/dispatch.ts      # comment の確認と role の選択
node agent/mastra-runner.ts # agent の実行と結果の投稿
node agent/finish.ts        # 起動した comment への完了の印
```

依存パッケージが要るのは2番目だけです。GitHub Actions の環境変数と secret が必要な entrypoint で、単独のローカル利用者 CLI ではありません。最終結果は元 issue/PR に通常の conversation comment として投稿されます。次に起動したときは、この結果と owner の過去の comment も Claude に渡ります（[過去の comment](dispatcher.md#過去の-comment)）。起動した comment には、処理中は 👀、完了後は 👍 が付きます（[リアクション](dispatcher.md#起動-comment-のリアクション)）。Reviewer も inline PR review comment ではなく通常 comment を使います。

`implementation` と `maintainer` は既存 branch から PR を作成できますが、新しい branch/file change/commit を作る tool は提供されていません。`implement.yml` から動かした `implementation` は変更案を出し、別の job が draft PR にします（[詳細](implementation-design.md)）。他 role は issue 作成と read/search が使えます。非機密の metadata は `run-<run-id>-<attempt>.json` に保存し、Actions artifact として upload します。
