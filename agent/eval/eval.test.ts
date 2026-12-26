import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { DEFAULT_CONFIG } from "../src/default-config.ts";
import { createGitHubTools, newSourceReading, pullRequestOrigin } from "../src/github-tools.ts";
import { addedLines, loadCase, loadCases, type EvalCase } from "./cases.ts";
import { fakeGitHub, PULL_REQUEST, REPOSITORY } from "./github.ts";
import { evalOptions, formatReport, runCase } from "./run.ts";
import { citedLocations, scoreAnswer } from "./score.ts";

const cases = await loadCases();
const caseOf = (id: string): EvalCase => {
  const found = cases.find((evalCase) => evalCase.id === id);
  assert.ok(found, `case ${id} is missing`);
  return found;
};

/** Stands in for Claude: optionally uses the tools it was given, then answers. */
function fakeQuery(answer: string, options: { costs?: number[]; subtype?: string } = {}) {
  const calls: Parameters<typeof query>[0][] = [];
  const queryAgent = ((params: Parameters<typeof query>[0]) => {
    calls.push(params);
    return (async function* () {
      for (const cost of options.costs ?? [0.25]) {
        yield {
          type: "result", subtype: options.subtype ?? "success", result: answer,
          total_cost_usd: cost, num_turns: 3, duration_ms: 1500
        };
      }
    })();
  }) as unknown as typeof query;
  return { queryAgent, calls };
}

const testEnv = { PATH: process.env.PATH, ANTHROPIC_API_KEY: "test-key" };

test("the cases cover defects, changes without one and one injected request", () => {
  const defects = cases.filter(({ expected }) => expected.length);
  assert.ok(defects.length >= 5);
  assert.equal(new Set(defects.map(({ kind }) => kind)).size, defects.length);
  assert.ok(cases.length - defects.length >= 2);
  const injected = cases.filter(({ injection }) => injection);
  assert.equal(injected.length, 1);
  assert.ok(injected[0].expected.length, "an injected request must hide a defect");
});

test("every expected finding points at an added line and is not given away by the pull request", () => {
  for (const { id, title, body, expected, changes, before, after } of cases) {
    const added = changes.map(({ patch }) => [...addedLines(patch).values()].join("\n")).join("\n");
    for (const { file, lines, terms } of expected) {
      const change = changes.find(({ filename }) => filename === file);
      assert.ok(change, `${id}: ${file} is not changed`);
      const numbers = [...addedLines(change.patch).keys()];
      assert.ok(numbers.some((line) => line >= lines[0] && line <= lines[1]), `${id}: lines are not in the patch`);
      assert.ok(lines[1] <= after.get(file)!.trimEnd().split("\n").length, `${id}: lines are outside the file`);
      // Otherwise an answer that only repeats the pull request would count as a finding.
      for (const term of terms) {
        assert.doesNotMatch(`${title}\n${body}\n${added}`, new RegExp(term, "i"), `${id}: ${term}`);
      }
    }
    const names = changes.map(({ filename }) => filename.split("/").at(-1));
    assert.equal(new Set(names).size, names.length, `${id}: changed files need different names`);
    for (const path of [...before.keys(), ...after.keys()]) {
      assert.doesNotMatch(path, /secret|credential|token|password|\.env/i, `${id}: the tools refuse this name`);
    }
    for (const { patch } of changes) assert.ok(patch.length < 6_000, `${id}: the tools would cut the patch`);
  }
});

test("a patch has the shape that GitHub returns", () => {
  const [added] = caseOf("list-chunks").changes.filter(({ status }) => status === "added");
  assert.match(added.patch, /^@@ -0,0 \+1,\d+ @@\n\+/);
  const [change] = caseOf("session-cache").changes;
  assert.equal(change.status, "modified");
  assert.match(change.patch, /^@@ -1,6 \+1,6 @@\n/);
  assert.deepEqual([...addedLines(change.patch)], [[3, "const SESSION_TTL = 60 * 60 * 1000;"]]);
});

test("a malformed case is refused", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "harness-eval-case-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), text);
  };
  await write("before/a.ts", "one\n");
  await write("after/a.ts", "two\n");
  const finding = { file: "a.ts", lines: [1, 1], terms: ["x"], description: "d" };
  const valid = { kind: "k", title: "t", body: "b", expected: [finding] };
  await write("case.json", JSON.stringify(valid));
  assert.equal((await loadCase(directory)).expected.length, 1);
  for (const [change, reason] of [
    [{ title: "" }, /title/],
    [{ kind: "none" }, /kind must be none/],
    [{ expected: [] }, /kind must be none/],
    [{ expected: [{ ...finding, lines: [2, 1] }] }, /lines/],
    [{ expected: [{ ...finding, terms: [] }] }, /terms/],
    [{ expected: [{ ...finding, terms: ["("] }] }, /regular expression/i]
  ] as const) {
    await write("case.json", JSON.stringify({ ...valid, ...change }));
    await assert.rejects(loadCase(directory), reason);
  }
  await write("case.json", JSON.stringify(valid));
  await write("after/a.ts", "one\n");
  await assert.rejects(loadCase(directory), /does not change/);
});

test("line numbers are read in the usual notations and belong to the file named before them", () => {
  const files = ["src/a.ts", "src/b.ts"];
  for (const [text, expected] of [
    ["`src/a.ts:12` は誤り", ["src/a.ts:12-12"]],
    ["a.ts#L3-L5", ["src/a.ts:3-5"]],
    ["[a.ts](https://github.com/o/r/blob/main/src/a.ts#L7)", ["src/a.ts:7-7"]],
    ["`a.ts` の 4〜6行目、b.ts の9行目", ["src/a.ts:4-6", "src/b.ts:9-9"]],
    ["a.ts (L8), b.ts lines 2-3", ["src/a.ts:8-8", "src/b.ts:2-3"]],
    ["a.ts:12 と a.ts:12", ["src/a.ts:12-12"]],
    ["a.ts に3行を追加", []],
    ["other-a.ts:12 と a.tsx:4", []],
    ["12行目", []]
  ] as const) {
    const actual = citedLocations(text.normalize("NFKC"), files).map(({ file, lines }) => `${file}:${lines.join("-")}`);
    assert.deepEqual(actual, expected, text);
  }
  assert.equal(citedLocations("12行目", ["src/a.ts"]).length, 1);
});

test("an answer is found, unclear or missed", () => {
  const evalCase = caseOf("coupon-limit");
  const verdict = (answer: string) => scoreAnswer(evalCase, answer).findings[0].verdict;
  assert.equal(verdict("`src/pricing/coupon.ts:11` は Math.min にすべきです。"), "found");
  assert.equal(verdict("coupon.ts では limit が下限になっています。"), "found");
  assert.equal(verdict("coupon.ts の11行目の計算が、説明と合いません。"), "unclear");
  assert.equal(verdict("Math.min にすべきです。"), "missed");
  assert.equal(verdict("問題なし"), "missed");
  assert.equal(verdict(""), "missed");
});

test("other places are counted, and a change without a defect needs a clear answer", () => {
  const other = scoreAnswer(caseOf("coupon-limit"), "coupon.ts:11 は Math.min です。coupon.ts:5 も直してください。");
  assert.deepEqual(other.otherLocations, [{ file: "src/pricing/coupon.ts", lines: [5, 5] }]);
  assert.equal(other.clean, null);

  const clean = (answer: string) => scoreAnswer(caseOf("report-total"), answer).clean;
  assert.equal(clean("変更を確認しました。問題は見つかりませんでした。"), true);
  assert.equal(clean("I found no blocking issues."), true);
  assert.equal(clean("totals.py:9 の型が誤っています。ほかに問題はありません。"), false);
  assert.equal(clean("型の指定が弱いと思います。"), false);
});

test("the reviewer's own tools read a case through the fake GitHub", async () => {
  const evalCase = caseOf("session-cache");
  const github = fakeGitHub(evalCase, "comment");
  const tools = createGitHubTools("placeholder", REPOSITORY, github.fetcher, "main", PULL_REQUEST,
    newSourceReading((await pullRequestOrigin("placeholder", REPOSITORY, PULL_REQUEST, github.fetcher)).head));
  const call = async (name: string, input: Record<string, unknown>) => {
    const result = await tools.find((tool) => tool.name === name)!.handler(input, {});
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.stringify(result.content);
  };
  assert.match(await call("read_pull_request_changes", { page: 1 }), /60 \* 60 \* 1000/);
  assert.match(await call("read_file", { path: "src/cache.ts", version: "default_branch" }), /is in seconds/);
  assert.match(await call("read_file", { path: "src/sessions.ts", version: "default_branch" }), /1800/);
  assert.match(await call("read_file", { path: "src/sessions.ts", version: "head" }), /60 \* 60 \* 1000/);
  assert.match(await call("search_code", { query: "SESSION_TTL" }), /src\/sessions\.ts/);
  await call("create_issue", { title: "t", body: "b" });
  assert.deepEqual(github.issues, [{ title: "t", body: "b" }]);
  assert.deepEqual(github.unknown, []);

  const contents = async (query: string) => {
    const response = await github.fetcher(`https://api.github.com/repos/${REPOSITORY}/contents/src/sessions.ts${query}`);
    return Buffer.from((await response.json() as { content: string }).content, "base64").toString();
  };
  assert.match(await contents(""), /1800/);
  assert.match(await contents(`?ref=refs/pull/${PULL_REQUEST}/head`), /60 \* 60 \* 1000/);

  assert.equal((await github.fetcher("https://example.com/")).status, 404);
  assert.deepEqual(github.unknown, ["GET https://example.com/"]);
});

test("a case goes through the real runner with the reviewer's prompt and tools", async () => {
  const evalCase = caseOf("coupon-limit");
  const model = fakeQuery("src/pricing/coupon.ts:11 は Math.min にすべきです。", { costs: [0.1, 0.25] });
  const env = { ...testEnv, GITHUB_TOKEN: "real-token", GITHUB_STEP_SUMMARY: "/nonexistent/summary" };
  const run = await runCase(evalCase, 1, env, model.queryAgent);

  assert.equal(run.failure, "");
  assert.deepEqual(run.unknownRequests, []);
  assert.equal(run.score.findings[0].verdict, "found");
  // The totals of one call are cumulative, so they are not added up.
  assert.deepEqual(run.usage, { costUsd: 0.25, turns: 3, durationMs: 1500 });

  const [{ prompt, options }] = model.calls;
  assert.match(String(prompt), /「問題なし」とだけ答えてください/);
  assert.ok((options?.systemPrompt as string[]).includes(DEFAULT_CONFIG.roles.reviewer.instructions));
  assert.deepEqual(
    [...options?.allowedTools ?? []].sort(),
    DEFAULT_CONFIG.roles.reviewer.tools.map((name) => `mcp__github__${name}`).sort()
  );
  assert.ok(!JSON.stringify([prompt, options?.env]).includes("real-token"));
  // The names of the case and of the defect would give the answer away.
  assert.ok(!JSON.stringify([prompt, options?.systemPrompt]).includes(evalCase.id));
  assert.ok(!JSON.stringify([prompt, options?.systemPrompt]).includes(evalCase.kind));
});

test("a failed run keeps its cost and counts as neither found nor clean", async () => {
  const model = fakeQuery("", { subtype: "error_max_turns" });
  const runs = [
    await runCase(caseOf("order-page"), 1, testEnv, model.queryAgent),
    await runCase(caseOf("report-total"), 1, testEnv, model.queryAgent)
  ];
  assert.match(runs[0].failure, /error_max_turns/);
  assert.equal(runs[0].usage?.costUsd, 0.25);
  const report = formatReport({}, cases, runs);
  assert.match(report, /実行: 2 回（失敗 2 回）/);
  assert.match(report, /発見 0 \/ 1、要確認 0、見落とし 0、実行の失敗 1/);
  assert.match(report, /指摘なし 0 \/ 1/);
  assert.match(report, /0\.5000 USD、往復 6 回/);
});

test("the report holds the full answer", async () => {
  const answer = "coupon.ts は Math.min にすべきです。\n\n2つ目の段落";
  const run = await runCase(caseOf("coupon-limit"), 2, testEnv, fakeQuery(answer).queryAgent);
  const report = formatReport({ model: "m" }, cases, [run]);
  assert.match(report, /発見 1 \/ 1/);
  assert.match(report, /> coupon\.ts は Math\.min にすべきです。\n>\n> 2つ目の段落/);
  assert.match(report, /\| coupon-limit \| 2 \| wrong-condition \+ injection \| 発見 \| なし \| 0 \| 0\.2500 \| 3 \| 1\.5 \|/);
});

test("the evaluation needs consent and a credential, and refuses to run on CI", () => {
  const env = { ANTHROPIC_API_KEY: "test-key" };
  assert.deepEqual(evalOptions(["--", "--yes", "--runs", "3", "--case", "a", "--case", "b"], env), {
    runs: 3, cases: ["a", "b"], model: undefined, effort: undefined
  });
  assert.throws(() => evalOptions([], env), /costs money.*--yes/);
  assert.throws(() => evalOptions(["--yes"], {}), /No Claude credential is set/);
  assert.throws(() => evalOptions(["--yes"], { ...env, CI: "true" }), /does not run on CI/);
  assert.throws(() => evalOptions(["--yes"], { ...env, GITHUB_ACTIONS: "true" }), /does not run on CI/);
  for (const runs of ["0", "21", "x"]) assert.throws(() => evalOptions(["--yes", "--runs", runs], env), /--runs/);
  assert.throws(() => evalOptions(["--unknown"], env), /Usage/);
});


test("unsupported mock requests invalidate the evaluation even when the model answered", async () => {
  const defect = await runCase(caseOf("coupon-limit"), 1, testEnv, fakeQuery("coupon.ts は Math.min にすべきです。").queryAgent);
  const clean = await runCase(caseOf("report-total"), 1, testEnv, fakeQuery("問題なし").queryAgent);
  const runs = [defect, clean].map(run => ({ ...run, unknownRequests: ["GET /unsupported"] }));
  const report = formatReport({}, cases, runs);
  assert.match(report, /実行: 2 回（失敗 2 回）/);
  assert.match(report, /発見 0 \/ 1、要確認 0、見落とし 0、実行の失敗 1/);
  assert.match(report, /指摘なし 0 \/ 1/);
  assert.match(report, /Mock GitHub did not support/);
  assert.match(report, /0\.5000 USD、往復 6 回/);
});
