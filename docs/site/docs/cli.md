---
title: CLI
description: Blume の利用コマンドと issue comment 経由の Agent 起動方法
---

# CLI と起動方法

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

`.github/agent/src/protocol.ts` が解析する形式:

```text
@claude --role <implementation|reviewer|designer|architect|maintainer> [--stack <id>] [--mcp <id1,id2,...>] <instruction>
```

- `--role` は必須で、最初の option でなければなりません。
- `--stack` は省略時 `pstack`。`--mcp` は省略時 `github` です。MCP は comma-separated ですが、現在設定されている MCP id は `github` のみです。
- option の重複・未知の option、空の instruction、未知の role は dispatcher が拒否します。このとき dispatcher は何も出力せずに正常終了するため、run は成功と表示され、返信は付きません。
- 設定にない stack/MCP を指定すると、dispatcher の job が失敗します。role の実行中に失敗した場合も返信は付かず、起動した comment に 😕 が付きます。理由は run のページに出ます（[失敗理由の表示](dispatcher.md#失敗理由の表示)）。
- 起動は owner-authored `issue_comment` `created` のみです。手動 `workflow_dispatch` はありません。
- 認証条件は comment author login と `GITHUB_REPOSITORY_OWNER` の完全一致で、GitHub App 経由で投稿された comment と、owner 以外による再実行は拒否します。owner login の条件により、通常の個人アカウントでは organization-owned repository で起動できません。
- Dispatcher は選択した `role` だけを `GITHUB_OUTPUT` に書き、instruction text を workflow output / shell command に渡しません。

Example:

```text
@claude --role reviewer --stack pstack --mcp github PR #42 をレビューして要点を説明してください。
```

## 実行入口と結果

Dispatcher workflow 内の entrypoint:

```sh
node .github/agent/dispatch.ts
```

依存パッケージを入れずに、Node.js の型除去の機能で TypeScript を直接実行します。Node.js 22.18 以上が必要です。

Role workflow は同じ issue-comment event を受け取り、固定 `AGENT_ROLE` と GitHub/OAuth secrets を設定して runner を起動します。

```sh
pnpm --dir .github/agent exec tsx mastra-runner.ts
```

これは GitHub Actions の環境変数と secrets が必要な workflow entrypoint で、単独のローカル利用者 CLI ではありません。Runner の最終結果は元 issue/PR に通常の conversation comment として投稿されます。起動した comment には、処理中は 👀、完了後は 👍 が付きます（[リアクション](dispatcher.md#起動-comment-のリアクション)）。Reviewer も inline PR review comment ではなく通常 comment を使います。

`implementation` と `maintainer` は既存 branch から PR を作成できますが、新しい branch/file change/commit を作る tool は提供されていません。他 role は issue 作成と read/search が使えます。Artifact は `.github/agent/artifacts/run-<run-id>-<attempt>.json` に非機密 metadata を保存し、workflow が upload します。
