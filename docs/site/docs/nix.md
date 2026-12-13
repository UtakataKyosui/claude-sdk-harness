---
title: Nix とキャッシュ
description: 開発シェルの固定とバイナリキャッシュの範囲
---

# Nix とキャッシュ

## 開発シェル

リポジトリルートの `flake.nix` と `flake.lock` は、Nix 開発シェルで使う nixpkgs と Node.js 22 系を固定します。Nix が利用可能な環境では次を実行します。

```sh
nix develop
node --version
```

Blume は Node.js 22.19 以上を要求します。flake を更新するときは `flake.lock` の差分をレビューし、新しい開発環境がこの要件を満たすことを確認してください。Nix がない場合は Node.js 22.19 以上を直接インストールできます。依存関係は `packageManager` で固定した pnpm 9.15.4 と `pnpm-lock.yaml` で管理します。

## lock の出所と検証状況

この作業環境には開始時点で Nix がありませんでした。`nixpkgs` の revision と `narHash` は、公開されている [nix-starter-configs の lock file](https://github.com/Misterio77/nix-starter-configs/blob/main/minimal/flake.lock) の同じ `nixpkgs` node から採用しており、値を推測して作ったものではありません。その後、一時的に Nix 2.18 を用意して lock 更新を試しましたが、ネットワークの DNS monitoring proxy が GitHub API を HTTP 403 で遮断し、ローカルで再生成・独立検証するところまでは到達できませんでした。したがって、この lock は既存の Nix lock entry に由来しますが、この環境では再計算済みとは主張しません。

ネットワーク利用可能な環境で、まず `nix flake metadata --json --no-write-lock-file .` で既存 hash を検証し、更新する場合は `nix flake update` を実行して lock 差分をレビューしてください。

## キャッシュの実態

flake はプロジェクト専用の binary cache を宣言・運用していません。Nix は利用者の Nix 設定で有効な substituter（たとえば標準の `cache.nixos.org`）を使える場合がありますが、実際にキャッシュが使われるかは設定、プラットフォーム、derivation のキャッシュ可否に依存します。

ここで固定しているのは開発シェルの入力です。Blume の依存関係は `docs/site/pnpm-lock.yaml` と pnpm の frozen-lockfile install で別に固定します。role workflows は `.github/agent/pnpm-lock.yaml` をキーに `actions/cache` で pnpm store を保存・復元します。これは GitHub Actions の依存キャッシュであり、Nix binary cache ではありません。flake は独自 binary cache を宣言しておらず、Nix が npm/pnpm パッケージを配布する、または CI が Nix cache hit するとは主張しません。独自 Nix cache を導入する場合は、運用主体、信頼設定、公開範囲、障害時の動作を別途設計してください。

## トラブルシューティング

- `nix develop` がない場合: Nix を導入するか、Node.js 22.19 以上、Corepack、pnpm 9.15.4 を直接使います。
- Node.js が古い場合: flake と lock の Node.js パッケージを見直し、`node --version` で確認します。
- cache miss が発生する場合: それだけで失敗とは限りません。Nix が必要な依存を取得・ビルドできるか確認します。独自 cache が存在する前提で設定を変更しないでください。
