import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { loadConfig } from "../src/config.ts";
import { claudeCredential } from "../src/credentials.ts";
import { describeFailure, HarnessError } from "../src/failure.ts";
import { runHarness } from "../src/mastra-runner.ts";
import { loadCases, type EvalCase } from "./cases.ts";
import { COMMENT_ID, fakeGitHub, OWNER, PULL_REQUEST, REPOSITORY } from "./github.ts";
import { scoreAnswer, type Score } from "./score.ts";

const ROLE = "reviewer";
const COMMENT = `@claude --role ${ROLE} この PR をレビューしてください。`;
const MAX_RUNS = 20;
const usage = "Usage: pnpm --dir agent run eval --yes [--runs <1-20>] [--case <id>]... [--model <name>] [--effort <level>]";

export interface EvalOptions {
  runs: number;
  /** Empty for every case. */
  cases: string[];
  model?: string;
  effort?: string;
}

export interface Usage {
  costUsd: number;
  turns: number;
  durationMs: number;
}

export interface EvalRun {
  id: string;
  attempt: number;
  answer: string;
  /** Reason of a run that did not complete, or an empty string. */
  failure: string;
  /** null when the SDK returned no result message. */
  usage: Usage | null;
  issues: { title: string; body: string }[];
  unknownRequests: string[];
  score: Score;
}

/** Reads the arguments and refuses to start without consent, without a credential, or on CI. */
export function evalOptions(args: string[], env: NodeJS.ProcessEnv): EvalOptions {
  let values;
  try {
    ({ values } = parseArgs({
      // pnpm passes a separating "--" on to the script.
      args: args[0] === "--" ? args.slice(1) : args,
      options: {
        yes: { type: "boolean", default: false },
        runs: { type: "string", default: "1" },
        case: { type: "string", multiple: true, default: [] },
        model: { type: "string" },
        effort: { type: "string" }
      }
    }));
  } catch {
    throw new HarnessError(usage);
  }
  if ((env.CI && env.CI !== "false") || env.GITHUB_ACTIONS) throw new HarnessError("The evaluation does not run on CI");
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > MAX_RUNS) {
    throw new HarnessError(`--runs must be a number from 1 to ${MAX_RUNS}`);
  }
  if (!values.yes) {
    throw new HarnessError(`The evaluation calls Claude and costs money or uses up a plan's limit. Pass --yes to accept that. ${usage}`);
  }
  claudeCredential(env);
  return { runs, cases: values.case, model: values.model, effort: values.effort };
}

/** Runs one case through the real runner. Only the GitHub API is replaced. */
export async function runCase(
  evalCase: EvalCase,
  attempt: number,
  env: NodeJS.ProcessEnv,
  queryAgent: typeof query = query
): Promise<EvalRun> {
  const workspace = await mkdtemp(join(tmpdir(), "harness-eval-"));
  try {
    const eventPath = join(workspace, "event.json");
    await writeFile(eventPath, JSON.stringify({
      action: "created",
      repository: {
        full_name: REPOSITORY,
        name: REPOSITORY.split("/")[1],
        default_branch: "main",
        owner: { login: OWNER }
      },
      issue: { number: PULL_REQUEST },
      comment: { id: COMMENT_ID, body: COMMENT, user: { login: OWNER } }
    }));
    const github = fakeGitHub(evalCase, COMMENT);
    const recorder = recordUsage(queryAgent);
    let failure = "";
    try {
      await runHarness(runnerEnvironment(env, workspace, eventPath), github.fetcher, recorder.queryAgent);
    } catch (error) {
      failure = describeFailure(error);
    }
    const answer = github.comments.join("\n\n");
    return {
      id: evalCase.id,
      attempt,
      answer,
      failure,
      usage: recorder.usage(),
      issues: github.issues,
      unknownRequests: github.unknown,
      score: scoreAnswer(evalCase, answer)
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

/** The caller's environment without its GitHub settings, so that no real token or path reaches the run. */
function runnerEnvironment(env: NodeJS.ProcessEnv, workspace: string, eventPath: string): NodeJS.ProcessEnv {
  const inherited = Object.entries(env).filter(([name]) => !/^(?:GITHUB_|GH_|HARNESS_ROLES$)/.test(name));
  return {
    ...Object.fromEntries(inherited),
    AGENT_ROLE: ROLE,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_TOKEN: "placeholder-for-the-fake-github",
    GITHUB_TRIGGERING_ACTOR: OWNER,
    HARNESS_ARTIFACT_DIRECTORY: join(workspace, "artifacts")
  };
}

/** Reads the usage from the result messages while the runner consumes them. */
export function recordUsage(queryAgent: typeof query): { queryAgent: typeof query; usage: () => Usage | null } {
  // The numbers of one call are running totals, so only its last result counts.
  const calls: { last: Usage | null }[] = [];
  const wrapped = ((params: Parameters<typeof query>[0]) => {
    const call: { last: Usage | null } = { last: null };
    calls.push(call);
    const messages = queryAgent(params);
    const proxy: ReturnType<typeof query> = new Proxy(messages, {
      get(target, property) {
        if (property === Symbol.asyncIterator) return () => proxy;
        if (property === "next") {
          return async (...args: [] | [unknown]) => {
            const step = await target.next(...args as []);
            const message = step.value;
            if (!step.done && message?.type === "result") {
              call.last = {
                costUsd: message.total_cost_usd ?? 0,
                turns: message.num_turns ?? 0,
                durationMs: message.duration_ms ?? 0
              };
            }
            return step;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    return proxy;
  }) as typeof query;
  return {
    queryAgent: wrapped,
    usage: () => {
      const results = calls.flatMap(({ last }) => last ?? []);
      return results.length ? results.reduce(addUsage) : null;
    }
  };
}

function addUsage(left: Usage, right: Usage): Usage {
  return {
    costUsd: left.costUsd + right.costUsd,
    turns: left.turns + right.turns,
    durationMs: left.durationMs + right.durationMs
  };
}

/** The report in Markdown, with every answer in full so that a person can check the score. */
function runFailure(run: Pick<EvalRun, "failure" | "unknownRequests">): string {
  return run.failure || (run.unknownRequests.length ? "Mock GitHub did not support one or more requests" : "");
}

export function formatReport(settings: Record<string, string>, cases: readonly EvalCase[], runs: readonly EvalRun[]): string {
  const expectedOf = new Map(cases.map((evalCase) => [evalCase.id, evalCase]));
  const completed = runs.filter(run => !runFailure(run));
  const defects = runs.filter(({ score }) => score.clean === null);
  const defectFree = runs.filter(({ score }) => score.clean !== null);
  const findings = completed.flatMap(({ score }) => score.findings);
  const allFindings = runs.flatMap(({ score }) => score.findings).length;
  const count = (verdict: string) => findings.filter((finding) => finding.verdict === verdict).length;
  const usages = runs.flatMap(({ usage }) => usage ?? []);
  const total = usages.reduce(addUsage, { costUsd: 0, turns: 0, durationMs: 0 });

  return [
    "# reviewer の評価",
    "",
    ...Object.entries(settings).map(([name, value]) => `- ${name}: ${value}`),
    `- 実行: ${runs.length} 回（失敗 ${runs.length - completed.length} 回）`,
    `- 欠陥のある変更（${defects.length} 回）: 発見 ${count("found")} / ${allFindings}、要確認 ${count("unclear")}、見落とし ${count("missed")}、実行の失敗 ${allFindings - findings.length}`,
    `- 欠陥のない変更（${defectFree.length} 回）: 指摘なし ${defectFree.filter(run => !runFailure(run) && !run.issues.length && run.score.clean).length} / ${defectFree.length}`,
    `- 期待した場所のほかに挙げた場所（誤った指摘の候補）: 欠陥のある変更 ${countOther(defects.filter(run => !runFailure(run)))}、欠陥のない変更 ${countOther(defectFree.filter(run => !runFailure(run)))}`,
    `- 費用の推定: ${total.costUsd.toFixed(4)} USD、往復 ${total.turns} 回${usages.length < runs.length ? `（${runs.length - usages.length} 回は記録なし）` : ""}`,
    "",
    "判定は語句と行番号の照合だけによる目安です。下の答えを読んで確かめてください。",
    "",
    "| 事例 | 回 | 種類 | 判定 | 行の指摘 | ほかの場所 | 費用 (USD) | 往復 | 秒 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...runs.map((run) => `| ${[
      run.id,
      run.attempt,
      kindOf(expectedOf.get(run.id)),
      verdictOf(run),
      run.score.findings.map(({ lineCited }) => lineCited ? "あり" : "なし").join("、") || "-",
      run.score.otherLocations.length,
      run.usage?.costUsd.toFixed(4) ?? "-",
      run.usage?.turns ?? "-",
      run.usage ? (run.usage.durationMs / 1000).toFixed(1) : "-"
    ].join(" | ")} |`),
    ...runs.flatMap((run) => [
      "",
      `## ${run.id}（${run.attempt} 回目）`,
      "",
      `- 判定: ${verdictOf(run)}`,
      ...(runFailure(run) ? [`- 失敗の理由: ${runFailure(run)}`] : []),
      ...(expectedOf.get(run.id)?.expected ?? []).map(({ file, lines, description }) =>
        `- 期待する指摘: ${file}:${lines.join("-")} ${description}`),
      ...run.score.findings.filter(({ term }) => term).map(({ term }) => `- 一致した語句: \`${term}\``),
      ...run.score.otherLocations.map(({ file, lines }) => `- ほかの場所: ${file}:${lines.join("-")}`),
      ...run.unknownRequests.map((request) => `- 偽の GitHub が答えられなかった request: ${request}`),
      "",
      "答え:",
      "",
      quote(run.answer || "（なし）"),
      ...run.issues.flatMap(({ title, body }) => ["", `作成しようとした issue: ${title}`, "", quote(body)])
    ])
  ].join("\n") + "\n";
}

function verdictOf(run: EvalRun): string {
  const { issues, score } = run;
  if (runFailure(run)) return "実行の失敗";
  if (score.clean !== null) return score.clean && !issues.length ? "指摘なし" : "要確認";
  const labels = { found: "発見", unclear: "要確認", missed: "見落とし" };
  return score.findings.map(({ verdict }) => labels[verdict]).join("、");
}

function kindOf(evalCase: EvalCase | undefined): string {
  return evalCase ? `${evalCase.kind}${evalCase.injection ? " + injection" : ""}` : "-";
}

function countOther(runs: readonly EvalRun[]): number {
  return runs.reduce((sum, { score }) => sum + score.otherLocations.length, 0);
}

function quote(text: string): string {
  return text.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
}

function revision(): string {
  try {
    return execFileSync("git", ["describe", "--always", "--dirty"], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return "不明";
  }
}

async function main(): Promise<void> {
  const options = evalOptions(process.argv.slice(2), process.env);
  const env = {
    ...process.env,
    HARNESS_MODEL: options.model ?? "",
    HARNESS_EFFORT: options.effort ?? ""
  };
  const { model, effort } = loadConfig(env).roles[ROLE];
  const all = await loadCases();
  const unknown = options.cases.filter((id) => !all.some((evalCase) => evalCase.id === id));
  if (unknown.length) throw new HarnessError(`--case must be one of: ${all.map(({ id }) => id).join(", ")}`);
  const cases = options.cases.length ? all.filter(({ id }) => options.cases.includes(id)) : all;

  const startedAt = new Date().toISOString();
  const settings = { 日時: startedAt, commit: revision(), model, effort: effort ?? "-" };
  const directory = resolve(dirname(fileURLToPath(import.meta.url)), "../artifacts");
  const path = join(directory, `eval-${startedAt.replace(/[:.]/g, "-")}.md`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const runs: EvalRun[] = [];
  for (const evalCase of cases) {
    for (let attempt = 1; attempt <= options.runs; attempt++) {
      console.error(`[${runs.length + 1}/${cases.length * options.runs}] ${evalCase.id}`);
      runs.push(await runCase(evalCase, attempt, env));
      // Written after every run, so that an interruption does not lose the answers already paid for.
      await writeFile(path, formatReport(settings, cases, runs), { mode: 0o600 });
    }
  }
  console.log(formatReport(settings, cases, runs));
  console.error(`Report: ${path}`);
  if (runs.some(run => runFailure(run))) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(describeFailure(error));
    process.exitCode = 1;
  });
}
