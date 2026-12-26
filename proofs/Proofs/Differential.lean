import Lean.Data.Json
import Proofs.Protocol

/-!
# Differential test: Lean model vs. the shared case table

`fixtures/protocol-cases.json` is the single table of inputs and expected outputs. The TypeScript
side (`.github/agent/src/differential.test.ts`) runs the same table against the real
`parseCommand` / `isAuthorizedIssueComment` / `dispatch`; this executable runs it against the
Lean model. If the model and the implementation disagree on any case, one of the two fails.

Usage (from `proofs/`, after `lake build`):
`lake env lean --run Proofs/Differential.lean [path/to/protocol-cases.json]`
(default `fixtures/protocol-cases.json`). Exit code 1 on any mismatch.
The module is also imported by `Proofs.lean`, so `lake build` type-checks it.
-/

open Lean Proofs

/-- Follow an object path; `none` when any step is missing. -/
def jpath (j : Json) : List String → Option Json
  | [] => some j
  | k :: ks => (j.getObjVal? k).toOption.bind fun v => jpath v ks

def jstr (j : Json) (p : List String) : Option Str :=
  (jpath j p).bind fun | .str s => some s.toList | _ => none

def jint (j : Json) (p : List String) : Option Int :=
  (jpath j p).bind fun | .num n => if n.exponent = 0 then some n.mantissa else none | _ => none

/-- `value != null` in TypeScript: `false` for a missing field and for `null`, otherwise `true`. -/
def jnonNull (j : Json) (p : List String) : Bool :=
  match jpath j p with
  | none | some .null => false
  | some _ => true

/-- Read the webhook-shaped event; fields of the wrong type behave like `undefined`. -/
def eventOfJson (j : Json) : Event :=
  { action := (jstr j ["action"]).getD []
    commentId := jint j ["comment", "id"]
    issueNumber := jint j ["issue", "number"]
    commentLogin := jstr j ["comment", "user", "login"]
    commentViaApp := jnonNull j ["comment", "performed_via_github_app"]
    commentBody := jstr j ["comment", "body"]
    repoFullName := jstr j ["repository", "full_name"]
    repoOwnerLogin := jstr j ["repository", "owner", "login"] }

def reqStr (j : Json) (k : String) : String :=
  match j.getObjVal? k with
  | .ok (.str s) => s
  | _ => ""

def renderCommand (c : Proofs.Command) : Json :=
  Json.mkObj [("role", c.role.asString), ("stack", c.stack.asString),
    ("mcps", Json.arr (c.mcps.map (fun m => Json.str m.asString)).toArray),
    ("instruction", c.instruction.asString)]

def runParse (c : Json) : Option String := do
  let body := reqStr c "body"
  let expected := (c.getObjVal? "expected").toOption.getD Json.null
  let actual := match parseCommand body.toList with
    | none => Json.null
    | some cmd => renderCommand cmd
  if actual == expected then none
  else some s!"expected {expected.compress}, model gave {actual.compress}"

/-- Gate cases use the fixed event name `issue_comment`; other event names are covered by the
`dispatch` section, where the TypeScript side exercises the real `dispatch`. -/
def runGate (c : Json) : Option String := do
  let event := (c.getObjVal? "event").toOption.getD Json.null
  let expected := (c.getObjVal? "expected").toOption.bind (fun v => v.getBool?.toOption)
  let actual := gate (lit "issue_comment") (eventOfJson event)
    (reqStr c "repository").toList (reqStr c "owner").toList (reqStr c "triggeringActor").toList
  if some actual == expected then none
  else some s!"expected {expected}, model gate gave {actual}"

def runDispatch (c : Json) : Option String := do
  let envJ := (c.getObjVal? "env").toOption.getD Json.null
  let env : Env :=
    { eventName := (reqStr envJ "GITHUB_EVENT_NAME").toList
      eventPath := "event.json".toList
      outputPath := (match envJ.getObjVal? "GITHUB_OUTPUT" with
        | .ok (.str s) => s | _ => "output.txt").toList
      repository := (reqStr envJ "GITHUB_REPOSITORY").toList
      owner := (reqStr envJ "GITHUB_REPOSITORY_OWNER").toList
      triggeringActor := (reqStr envJ "GITHUB_TRIGGERING_ACTOR").toList }
  let payload : Option Event :=
    match c.getObjVal? "event" with
    | .ok j => some (eventOfJson j)
    | _ => none
  let outcome := Proofs.dispatch defaultConfig env payload
  let (name, out) : String × Json := match outcome with
    | .skipped => ("skipped", Json.null)
    | .failed => ("failed", Json.null)
    | .emitted _ => ("emitted", match outcome.output with
        | some o => Json.str o.asString
        | none => Json.null)
  let expected := (c.getObjVal? "expected").toOption.getD Json.null
  let expName := reqStr expected "outcome"
  let expOut := (expected.getObjVal? "output").toOption.getD Json.null
  if name == expName && out == expOut then none
  else some s!"expected {expected.compress}, model gave outcome={name} output={out.compress}"

def runSection (root : Json) (section_ : String) (run : Json → Option String) : IO Nat := do
  let cases := match root.getObjVal? section_ with
    | .ok (.arr a) => a
    | _ => #[]
  let mut failures := 0
  if cases.isEmpty then
    IO.eprintln s!"FAIL [{section_}]: the table has no cases"
    failures := 1
  for c in cases do
    match run c with
    | none => pure ()
    | some msg =>
      failures := failures + 1
      IO.eprintln s!"FAIL [{section_}] {reqStr c "name"}: {msg}"
  IO.println s!"{section_}: {cases.size - failures}/{cases.size} cases agree with the model"
  return failures

/-- The role and configuration key sets recorded in the table must equal the model's. -/
def runMeta (root : Json) : IO Nat := do
  let strs (j : Option Json) : List String :=
    match j with
    | some (.arr a) => a.toList.filterMap fun | .str s => some s | _ => none
    | _ => []
  let get (p : List String) : List String := strs (jpath root p)
  let model (l : List Str) : List String := l.map List.asString
  let checks : List (String × List String × List String) :=
    [("supportedRoles", get ["supportedRoles"], model supportedRoles),
     ("defaultConfig.roles", get ["defaultConfig", "roles"], model defaultConfig.roles),
     ("defaultConfig.skills", get ["defaultConfig", "skills"], model defaultConfig.skills),
     ("defaultConfig.mcps", get ["defaultConfig", "mcps"], model defaultConfig.mcps)]
  let mut failures := 0
  for (name, table, m) in checks do
    if table != m then
      failures := failures + 1
      IO.eprintln s!"FAIL [meta] {name}: table {table}, model {m}"
  IO.println s!"meta: {checks.length - failures}/{checks.length} key sets agree with the model"
  return failures

def main (args : List String) : IO UInt32 := do
  let path := args.headD "fixtures/protocol-cases.json"
  let text ← IO.FS.readFile path
  match Json.parse text with
  | .error e =>
    IO.eprintln s!"cannot parse {path}: {e}"
    return 1
  | .ok root =>
    let m ← runMeta root
    let a ← runSection root "parse" runParse
    let b ← runSection root "gate" runGate
    let d ← runSection root "dispatch" runDispatch
    let total := m + a + b + d
    if total == 0 then
      IO.println "differential: model agrees with every case"
      return 0
    else
      IO.eprintln s!"differential: {total} mismatching case(s)"
      return 1

-- Run the table at build time: `lake build` fails on any disagreement between the model and
-- `fixtures/protocol-cases.json` (Lake runs Lean from the `proofs/` directory).
#eval show IO Unit from do
  let code ← main []
  if code != 0 then throw (IO.userError "differential test failed: see FAIL lines above")
