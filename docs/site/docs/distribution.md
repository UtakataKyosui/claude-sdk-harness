---
title: 配布
description: degit を使った将来のテンプレート配布案
---

# 配布

## 現状

`.github/agent/package.json` は GitHub Actions 内で依存関係を管理するための非公開パッケージです。リポジトリのコードは MIT、取り込んだ pstack スキルも MIT です。それぞれの著作権表示とライセンスを保持します。Claude Agent SDK の README は [Anthropic Commercial Terms](https://www.anthropic.com/legal/commercial-terms) を参照しています。将来 npm で配布する場合は、同梱ファイルと依存関係の配布条件を確認します。

GitHub 上のこのリポジトリ（`UtakataKyosui/claude-sdk-harness`）は public ですが、ハーネスはリポジトリ直下の `action.yml` で1つの Action になっています（[アーキテクチャ](architecture.md)）。版の付いたリリースはまだありません。このリポジトリには degit 設定やテンプレート専用ディレクトリがありません。したがって、プロジェクト固有の実行可能な `degit owner/repo/path` コマンドや公開済みテンプレートはありません。degit 自体は `owner/repo` または `owner/repo/subdirectory` 形式で GitHub の公開リポジトリからファイルを取得する候補です。

## 計画

テンプレートの公開元は未確定です。`<owner>/<repo>/<template-directory>` は placeholder で、実在する配布元を示しません。

配布用の source directory と公開 GitHub repository/path を決め、package manifest、`.github/agent`、workflow、config のどこまでを生成するかを確定します。その後、CLI を一時利用してテンプレートを取得する例は次の形です（placeholder のままであり、現時点では実行可能な project command ではありません）。

```sh
npx degit <owner>/<repo>/<template-directory> <target-directory>
```

公開先、テンプレートパス、更新・互換性方針が検証されるまでは、placeholder を実値に置き換えたり、CI でこのコマンドを実行したりしないでください。`degit` はリポジトリのコピー手段であり、現行ランタイムの依存関係や Nix cache の構成要素ではありません。
