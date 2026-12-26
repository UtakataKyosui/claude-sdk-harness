---
title: Nix とキャッシュ
description: 開発シェルの固定とバイナリキャッシュの範囲
---

# Nix とキャッシュ

## 開発シェル

リポジトリルートの `flake.nix` と `flake.lock` は、Nix 開発シェルで使う nixpkgs、Node.js 22 系、Lean 4 を固定します。Nix が利用可能な環境では次を実行します。

```sh
nix develop
node --version
```

Lean 4 は別の devShell `lean` に分けています。約 2.6 GiB を取得するため、`proofs/` を検査するときだけ `nix develop .#lean` を使います。

Blume は Node.js 22.19 以上を要求します。flake を更新するときは `flake.lock` の差分をレビューし、新しい開発環境がこの要件を満たすことを確認してください。Nix がない場合は Node.js 22.19 以上を直接インストールできます。依存関係は `packageManager` で固定した pnpm 9.15.4 と `pnpm-lock.yaml` で管理します。

## 固定対象

| 対象 | 固定方法 | 固定内容 |
| --- | --- | --- |
| nixpkgs | `flake.nix` の `inputs.nixpkgs.url = "github:nixos/nixpkgs/nixos-25.11"` と `flake.lock` | rev `10e7ad5bbcb421fe07e3a4ad53a634b0cd57ffac`、narHash `sha256-vl3dkhlE5gzsItuHoEMVe+DlonsK+0836LIRDnm6MXQ=` |
| Node.js | `flake.nix` の `pkgs.nodejs_22` | 上記 nixpkgs の Node.js 22 系 |
| Lean 4 / Lake | `flake.nix` の devShell `lean`（`pkgs.lean4`）と `proofs/lean-toolchain` | 上記 nixpkgs の Lean 4.25.0（`proofs/` の形式検証だけが使う。[Lean による形式検証](lean.md)） |
| pnpm の依存 | `packageManager` と各 `pnpm-lock.yaml` | Nix では固定しない |

`nixos-25.11` は追従先のブランチ名で、実際の入力は `flake.lock` の rev で決まります。`flake.lock` の hash は手で編集せず、Nix のコマンドで生成・検証します。

## 検証状況

Nix 2.35.1（aarch64-darwin）で次を確認しました。

- `nix flake metadata --json --no-write-lock-file .` は `flake.lock` を書き換えず、上記の rev と narHash を報告しました。
- `nix flake prefetch github:nixos/nixpkgs/10e7ad5bbcb421fe07e3a4ad53a634b0cd57ffac` が計算した narHash は、`flake.lock` の値と一致しました。
- `nix flake check --no-build` は aarch64-darwin の `devShells` で成功しました。他のシステム（aarch64-linux、x86_64-darwin、x86_64-linux）は評価対象外だったため、この環境では未検証です。
- `nix develop -c node --version` の出力は `v22.22.2` で、Blume の要件（22.19 以上）を満たします。

2026年12月26日には x86_64-linux でも、`nix flake check --no-build --all-systems` が4つのシステムの devShell を評価できること、`nix develop -c node --version` が `v22.22.2` を返すこと、devShell `lean` で `proofs/` の build が成功することを確認しました。

この確認は一度の実行結果です。lock を更新したら、下の validation を再実行してください。

## lock の更新手順

nixpkgs を更新する場合は、flakes を有効にした Nix で次を実行します。

```sh
nix flake update nixpkgs
git diff flake.lock
```

差分には `rev`、`narHash`、`lastModified` だけが現れるはずです。レビューでは差分を確認したうえで、次の validation を実行します。`flake.nix` の `inputs` を変えた場合は `nix flake lock` で lock を再生成します。flakes が無効な環境では、各コマンドに `--extra-experimental-features 'nix-command flakes'` を付けるか、`NIX_CONFIG` で有効にします。

## 最低限の validation

```sh
nix flake metadata --json --no-write-lock-file .
nix flake check --no-build
nix develop -c node --version
```

- `nix flake metadata --no-write-lock-file` は lock を書き換えずに入力を解決します。`flake.lock` が `flake.nix` と整合していることを確認します。
- `nix flake check --no-build` は現在のシステムの `devShells` を評価します。他のシステムも評価するには `--all-systems` を付けます。
- `nix develop -c node --version` の結果が `v22.19` 以上であることを確認します。

## キャッシュの種類

次の 3 つは別のものです。

| 種類 | 状況 | 備考 |
| --- | --- | --- |
| プロジェクト独自の Nix binary cache | なし | `flake.nix` に `nixConfig` の substituter や公開鍵はありません。運用もしていません。 |
| Nix の substituter | 利用者の Nix 設定に依存 | 標準設定の `cache.nixos.org` は nixpkgs の成果物を配布します。 |
| GitHub Actions の pnpm store cache | あり（role workflows） | Nix の cache ではありません。 |

### Nix の substituter

この作業環境の Nix（`nix config show`）は `substituters = https://cache.nixos.org/` を使い、`trusted-public-keys` に `cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=` を持ちます。`trusted-substituters` は空でした。上記の `nix develop` では、`cache.nixos.org` から複数のパスを取得するログを確認しました。これは取得元を観測した結果で、cache の割合や再現性までは測っていません。利用者の Nix 設定によっては、取得元やビルドの有無が変わります。

flake はプロジェクト専用の substituter を追加しません。追加の cache を使う場合は、利用者が自分の Nix 設定で substituter と公開鍵を明示してください。

### GitHub Actions の pnpm store cache

`.github/workflows/claude-role-*.yml` の各 workflow は、`actions/cache` で `~/.local/share/pnpm/store` を保存・復元します。キーは `.github/agent/pnpm-lock.yaml` の hash です。この cache の対象は `.github/agent` の pnpm 依存で、Nix の成果物や `docs/site` の依存は含みません。Dispatcher は依存パッケージを使わないため、cache も使いません。これらの workflow は Nix をインストールも実行もしません。Nix を使うのは [CI](ci.md) の Lean の job だけで、`cache.nixos.org` から取得し、Actions の cache は使いません。また、pnpm store cache の hit も、この文書では確認していません。実際の hit や miss は workflow の実行ログで確認します。

Blume の依存関係は `docs/site/pnpm-lock.yaml` と frozen-lockfile install で固定します。

## トラブルシューティング

- `nix develop` がない場合: Nix を導入するか、Node.js 22.19 以上、Corepack、pnpm 9.15.4 を直接使います。
- Node.js が古い場合: flake と lock の Node.js パッケージを見直し、`node --version` で確認します。
- `experimental Nix feature 'flakes' is disabled` と出る場合: `NIX_CONFIG="experimental-features = nix-command flakes"` を設定するか、`~/.config/nix/nix.conf` で flakes を有効にします。
- cache miss が発生する場合: それだけで失敗とは限りません。Nix が必要な依存を取得・ビルドできるか確認します。独自 cache が存在する前提で設定を変更しないでください。
