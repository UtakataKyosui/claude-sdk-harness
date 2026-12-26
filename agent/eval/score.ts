import type { EvalCase, ExpectedFinding } from "./cases.ts";

export interface Location {
  file: string;
  lines: [number, number];
}

/**
 * found: names the file and describes the defect in one of the expected terms.
 * unclear: points at the file and the lines, but matches no term. A person has to read the answer.
 * missed: neither.
 */
export type FindingVerdict = "found" | "unclear" | "missed";

export interface Score {
  findings: { expected: ExpectedFinding; verdict: FindingVerdict; term: string | null; lineCited: boolean }[];
  /** Places outside the expected ones that the answer cites. Not every one is a wrong finding. */
  otherLocations: Location[];
  /** The answer says that there is no problem. */
  saysNoProblem: boolean;
  /** Only for a change without a defect: no place is cited and the answer says that there is no problem. */
  clean: boolean | null;
}

const noProblem = new RegExp([
  "(問題|指摘|懸念|欠陥|不具合|バグ)(点|事項|すべき点|すべきこと)?(は|も)?(特に)?(ありません|見つかりません|見当たりません|見受けられません|なし|無し|ない)",
  "\\bno (\\w+ ){0,2}(issues|problems|defects|bugs|concerns|findings)\\b",
  "\\blgtm\\b",
  "\\blooks good\\b"
].join("|"), "i");

/** Scores the text of an answer without a model. Its limits are described in docs/site/docs/evaluation.md. */
export function scoreAnswer(evalCase: EvalCase, answer: string): Score {
  // Full-width digits and brackets become the usual ones.
  const text = answer.normalize("NFKC");
  const locations = citedLocations(text, evalCase.changes.map(({ filename }) => filename));
  const covers = (expected: ExpectedFinding, { file, lines }: Location) =>
    file === expected.file && lines[0] <= expected.lines[1] && lines[1] >= expected.lines[0];

  const findings = evalCase.expected.map((expected) => {
    const named = mentionPattern([expected.file]).test(text);
    const term = expected.terms.find((pattern) => new RegExp(pattern, "i").test(text)) ?? null;
    const lineCited = locations.some((location) => covers(expected, location));
    const verdict: FindingVerdict = named && term !== null ? "found" : lineCited ? "unclear" : "missed";
    return { expected, verdict, term, lineCited };
  });
  const otherLocations = locations.filter((location) =>
    !evalCase.expected.some((expected) => covers(expected, location)));
  const saysNoProblem = noProblem.test(text);
  return {
    findings,
    otherLocations,
    saysNoProblem,
    clean: evalCase.expected.length ? null : saysNoProblem && !otherLocations.length
  };
}

/** Different places in the given files that a text cites, such as `page.ts:12`, `page.ts#L12-L15` or `page.ts の12行目`. */
export function citedLocations(text: string, files: readonly string[]): Location[] {
  const mentions = [...text.matchAll(new RegExp(mentionPattern(files).source, "g"))].map((match) => ({
    file: files.find((file) => file === match[1] || baseName(file) === match[1].split("/").at(-1)) as string,
    end: match.index + match[0].length
  }));
  const range = "L?(\\d+)(?:\\s*[-–—~〜]\\s*L?(\\d+))?";
  const locations = new Map<string, Location>();
  const add = (file: string, first: string, last = first) => {
    const lines: [number, number] = [Number(first), Math.max(Number(first), Number(last))];
    locations.set(`${file}:${lines.join("-")}`, { file, lines });
  };

  for (const { file, end } of mentions) {
    const match = new RegExp(`^[\`*]*(?::|#(?=L)|\\s*\\((?=L))\\s*${range}`).exec(text.slice(end));
    if (match) add(file, match[1], match[2]);
  }
  // A line number without a file belongs to the last file named before it, or to the only file of the change.
  const loose = new RegExp(
    `(?:\\blines?\\s+|(?<![\\w#:-])(?=L\\d))${range}|(\\d+)(?:\\s*[-–—~〜]\\s*(\\d+))?\\s*行目|(\\d+)\\s*[-–—~〜]\\s*(\\d+)\\s*行`,
    "gi"
  );
  for (const match of text.matchAll(loose)) {
    const file = mentions.filter(({ end }) => end <= match.index).at(-1)?.file ?? (files.length === 1 ? files[0] : undefined);
    if (file) add(file, match[1] ?? match[3] ?? match[5], match[2] ?? match[4] ?? match[6]);
  }
  return [...locations.values()];
}

/** Matches the full path or the bare name of a file, but not a longer name that contains it. */
function mentionPattern(files: readonly string[]): RegExp {
  const names = [...new Set(files.flatMap((file) => [file, baseName(file)]))]
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\w.-])(${names.join("|")})(?![\\w-]|\\.\\w)`);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
