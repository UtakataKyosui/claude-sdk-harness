---
title: Lean による形式検証
description: dispatcher の command parser と認可 gate を Lean 4 でモデル化して証明した範囲、モデルと実装の差、実行方法、axiom 検査。agent が Lean を操作する runner 連携は未実装
---

## 状態

`proofs/` に Lean 4 の project があり、`.github/agent/src/protocol.ts` と `dispatch.ts` の安全性に関わる論理を **モデル化して証明** しています。Lean は開発時の検証で、[CI](ci.md) では関係するファイルを変えた PR と `main` への push で実行します。AEL と同じく、Action からは呼ばれません（[AEL による機械検査](ael.md)）。

次は実装していません。

- agent が Lean の証明を書く、または検査するための runner 連携（MCP ツール、allowlist、隔離実行）。現行の runner は SDK built-in tools を空にしており、ファイル書き込みと shell を許可していません（[実行契約](runtime.md)）。
- mathlib など外部依存の利用。`proofs/` は Lean core だけを使い、`lakefile.toml` に `require` はありません。

## 何を証明したか

証明の対象は TypeScript ではなく、`proofs/Proofs/Protocol.lean` にある Lean のモデルです。モデルと実装の差は次の「モデルと実装の差」を参照してください。

### モデルと TypeScript の対応

| Lean の定義 | 対応する TypeScript |
| --- | --- |
| `takeToken`, `trim`, `isWs` | `protocol.ts` の `takeToken`、`String.prototype.trim`、正規表現の `\s` |
| `isIdentifier`, `supportedRoles` | `types.ts` の `isIdentifier` と `supportedRoles` |
| `parseOpts`, `parseCommand` | `protocol.ts` の `parseCommand`（option の `while` loop を含む） |
| `repositoryIdentity` | `protocol.ts` の `repositoryIdentity` |
| `isAuthorizedIssueComment`, `gate` | `dispatch.ts` の `isAuthorizedIssueComment` と、`GITHUB_EVENT_NAME === "issue_comment"` の判定 |
| `validateConfig`, `resolveSelections` | `config.ts` の `validateConfig`、`dispatch.ts` の `resolveSelections`（key の検査だけ） |
| `dispatch`, `Outcome` | `dispatch.ts` の `dispatch`（null は `skipped`、例外は `failed`、`GITHUB_OUTPUT` への書き込みは `emitted`） |

### 定理

定理は `proofs/Proofs/Theorems.lean` と `proofs/Proofs/Parser.lean` にあります。`sorry` と追加の `axiom` はありません。

| 定理 | 内容 |
| --- | --- |
| `parse_role_mem` | parse が成功すれば、role は 5 つの設定済み role のどれか |
| `parse_role_is_second_token` | role は `@claude --role` の直後の token で、instruction には影響されない |
| `parse_requires_mention` | parse が成功するのは、trim 後の本文が `@claude ` で始まるときだけ |
| `parse_instruction_nonempty` | instruction は空ではない |
| `parse_stack_identifier`, `parse_mcps_valid` | stack は identifier、MCP は空でなく、各要素が identifier で重複しない |
| `parse_no_duplicate_options` | 成功した parse が読んだ option に重複がない（重複 option は拒否） |
| `parse_only_known_options` | 成功した parse が読んだ option は `--stack` と `--mcp` だけ（未知の option、2 つ目の `--role` は拒否） |
| `opts_duplicate_stack_rejected`, `opts_duplicate_mcp_rejected` | すでに指定した `--stack` / `--mcp` が再び現れると、後続が何であっても拒否 |
| `opts_unknown_rejected`, `opts_missing_value_rejected`, `opts_malformed_mcp_rejected` | 未知の option、値のない option、識別子でない MCP 要素（`github,` など）を拒否 |
| `gate_sound` | gate が通るなら、event 名は `issue_comment`、action は `created`、comment の author login は owner と完全一致し、GitHub App 経由の投稿ではなく、その実行を始めた人も owner |
| `gate_rejects_other_action`, `gate_rejects_other_event`, `gate_rejects_other_author` | action、event 名、author のいずれかが違えば拒否（大文字小文字違いも拒否） |
| `gate_rejects_app_comment` | GitHub App 経由の comment は、author が owner でも拒否 |
| `gate_rejects_other_actor` | 実行を始めた人（再実行した人）が owner でなければ、owner の comment でも拒否 |
| `gate_ignores_body` | gate の判定は comment 本文に依存しない |
| `gate_org_never_accepts` | owner が organization の login で、ユーザーと organization の login が重ならないなら、ユーザーの comment は gate を通らない |
| `dispatch_emitted_sound` | `dispatch` が role を出力するなら、gate と parser を通った command の role で、5 つの role のどれか |
| `dispatch_output_fixed` | `GITHUB_OUTPUT` に書かれる文字列は、必ず `role=<r>\n`（`r` は 5 つの role のどれか）の 5 通りのどれか |
| `dispatch_outputs_single_line` | その 5 通りは、末尾に改行が 1 つだけの 1 行 |
| `dispatch_org_never_emits` | organization 所有の repository では、ユーザーの comment から出力は生じない |
| `dispatch_app_comment_never_emits` | GitHub App 経由の comment から出力は生じない |
| `dispatch_other_actor_never_emits` | owner 以外が始めた実行から出力は生じない |
| `dispatch_wrong_event_never_emits` | event 名が `issue_comment` でなければ出力は生じない |

`dispatch_output_fixed` により、出力は固定の 5 通りの集合に含まれます。comment の instruction は任意の文字列ですが、その内容が出力に現れる経路はモデル上ありません。

`parse_no_duplicate_options` と `parse_only_known_options` は、証明用に parser が読んだ option 名を保持する `seen` について述べています。`seen` は TypeScript にはなく、ほかの結果には影響しません。TypeScript の挙動に近い形の主張は `opts_*_rejected` の補題です。

## モデルと実装の差

証明が保証するのはモデルの性質で、TypeScript の実装そのものではありません。差は次のとおりです。

- **文字列。** モデルは Unicode code point の列、JavaScript は UTF-16 の code unit の列です。`\s` と `trim` の空白集合は BMP の範囲で同じものを `isWs` に書いていますが、これは JavaScript の仕様を読んで写したもので、機械的な照合ではありません。role や option のように比較する token は ASCII です。
- **設定。** モデルの `Config` は role、skill profile（stack）、MCP の key だけです。`validateConfig` が見る tool 名、model、effort は含まず、`loadConfig` による Action の入力の反映も扱いません。`dispatch` が認証情報の数を確かめる処理も含みません（失敗が増えるだけで、出力は増えません）。role の一部だけを使う設定は `Config` で表せます。
- **event。** モデルは `dispatch` が読む field だけを持つ `Event` です。表の `eventRaw`（event file の生の文字列）は、内容によらず「解析できない payload」としてモデルに渡し、`failed` と見なします。JSON として正しい `null` は TypeScript でも `TypeError` で `failed` ですが、`5` のような object でない値は TypeScript では `skipped` になりえ、モデルとは結果が分かれます（どちらも出力は生じません。表には解析できない文字列だけを含めています）。`performed_via_github_app` は、null か欠落なら `false`、それ以外なら `true` の1つの値（`commentViaApp`）として持ちます。数値は、指数が 0 の JSON 整数だけを整数として読むため、`8.0` のような表記は TypeScript と異なる扱いになりえます。
- **runner の再確認。** runner が GitHub API で comment を取り直し、作者、本文、`performed_via_github_app` を確かめる処理はモデルの外です。`mastra-execution.test.ts` で確認しています。過去の comment の選別もモデルの外で、`conversation.test.ts` で確認しています。
- **出力の書き込み。** ファイルへの書き込みの失敗、`GITHUB_OUTPUT` の内容そのもの、Action の step の解釈、起動した comment のリアクションはモデルの外です。
- **定理 `gate_org_never_accepts` の仮定。** GitHub のユーザー名と organization 名は同じ名前空間にあり、重ならないことを仮定します。この仮定は Lean の中では証明していません。実装は login を大文字小文字を区別して比較するため、実際の判定は仮定より厳しくなります。
- **parser の再帰。** `parseOpts` は入力の長さで停止性を証明した再帰関数で、TypeScript の `while` と対応します。

### differential test による橋渡し

モデルと実装のずれを部分的に検出するため、共通の表 `proofs/fixtures/protocol-cases.json` を両方で評価します。

- TypeScript: `.github/agent/src/differential.test.ts` が、実際の `parseCommand`、`isAuthorizedIssueComment`、`dispatch` に表を適用します。`pnpm test` に含まれ、Lean は不要です（JSON を読むだけです）。
- Lean: `proofs/Proofs/Differential.lean` が同じ表をモデルに適用します。`lake build` の中で実行され、不一致があれば build が失敗します。

表は parse、gate、dispatch の 3 種類で、空白の種類（NBSP、全角空白、BOM、` `）、識別子の長さの境界、重複・未知・不正な option、数値の安全整数の境界、GitHub App 経由の投稿、owner 以外による再実行、organization の repository、instruction への注入文字列を含みます。両側の期待値は同じファイルから読むため、どちらかが食い違うと、その側のテストが失敗します。

これは有限個の入力の照合であり、モデルが実装を精密化している（実装の全入力で一致する）ことの証明ではありません。表にない入力でのずれは検出できません。

## 実行方法

Lean の toolchain は、ドキュメント用の開発シェルと分けた Nix の devShell `lean` で提供します。toolchain は約 2.6 GiB あるため、通常の `nix develop` には入りません。`flake.lock` の nixpkgs（rev `10e7ad5bbcb421fe07e3a4ad53a634b0cd57ffac`）から Lean 4.25.0 が入ります。`proofs/lean-toolchain` も `leanprover/lean4:v4.25.0` です（elan は使いません）。

```sh
cd proofs
nix develop ..#lean -c lake build
```

`..#lean` はルートの `flake.nix` の devShell `lean` を指します。flakes が無効な環境では `NIX_CONFIG="experimental-features = nix-command flakes"` を設定します。Nix を使わない場合は Lean 4.25.0 と Lake を別に用意してください。

`lake build` は次をまとめて行います。

1. モデル、補題、定理の検査（定理が証明できなければ失敗します）。
2. differential test のモデル側の実行（`fixtures/protocol-cases.json` を変えると再実行されます）。
3. axiom 検査。

differential test の Lean 側だけを単独で実行する場合は、`lake build` の後に次を実行します。

```sh
nix develop ..#lean -c lake env lean --run Proofs/Differential.lean
```

TypeScript 側は次です。

```sh
cd .github/agent
pnpm test
pnpm typecheck
```

`proofs/.lake/` は build の生成物で、git 管理外です。

## axiom の検査

`proofs/Proofs/AxiomCheck.lean` は、`#check_axioms` と `#check_all_axioms Proofs` を定義して実行します。

- 主な定理それぞれが依存する axiom を表示し、`propext`、`Classical.choice`、`Quot.sound` 以外に依存すると build を失敗させます。
- `Proofs` namespace の全 theorem と definition（`lake build` の出力では 180 件）を同じ規則で検査します。
- `sorry`（`sorryAx`）、`axiom` 宣言、`native_decide`（`Lean.ofReduceBool`）はこの規則で拒否されます。拒否されることは、検査の外で一時的に `sorry`、`axiom`、`native_decide` を含む宣言を作って確認しました。

`lake build` の出力には、次の行が出ます。

```text
checked 180 declarations under 'Proofs'; axioms used: [propext, Quot.sound, Classical.choice]
```

新しい定理を別の module に置く場合は、`AxiomCheck.lean` からその module を import してください。import されていない module の宣言は、`#check_all_axioms` から見えません。

## 現状の限界と今後

- 証明の対象は上の「モデルと実装の差」の範囲だけです。TypeScript から Lean への自動の対応づけ（コード生成や精密化の証明）はありません。
- `protocol.ts` や `dispatch.ts` を変更したら、`proofs/Proofs/Protocol.lean` と `fixtures/protocol-cases.json` を同じ変更で更新します。表の評価は `pnpm test` と `lake build` の両方にあるため、片方だけを変えると、どちらかが失敗します。ただし、表が網羅していない変更は検出できません。
- agent に Lean を操作させる場合は、任意の shell を渡さない専用ツール、role ごとの allowlist、GitHub 書き込み権限のない隔離環境、`sorry` と追加 `axiom` の拒否を、先に合意する必要があります。現在の設計案はありません。
