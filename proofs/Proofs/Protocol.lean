/-!
# Model of `.github/agent/src/protocol.ts` and the dispatcher gate

Everything here is a *model*: a small, executable Lean translation of the TypeScript
security logic. Each definition names the TypeScript function it mirrors.
Strings are `List Char` (code points) so that the proofs can use list lemmas.
Known abstractions are listed in `docs/site/docs/lean.md`.
-/

namespace Proofs

/-- Strings are modelled as lists of code points. -/
abbrev Str := List Char

/-- Source literal helper. -/
def lit (s : String) : Str := s.toList

/-! ## Lexical helpers -/

/-- JavaScript `\s` and `String.prototype.trim` white space (WhiteSpace + LineTerminator). -/
def isWs (c : Char) : Bool :=
  let n := c.toNat
  n == 0x09 || n == 0x0A || n == 0x0B || n == 0x0C || n == 0x0D || n == 0x20 ||
  n == 0xA0 || n == 0x1680 || (0x2000 ≤ n && n ≤ 0x200A) || n == 0x2028 ||
  n == 0x2029 || n == 0x202F || n == 0x205F || n == 0x3000 || n == 0xFEFF

/-- `String.prototype.trimStart`. -/
def trimStart (s : Str) : Str := s.dropWhile isWs

/-- `String.prototype.trimEnd`. -/
def trimEnd (s : Str) : Str := (trimStart s.reverse).reverse

/-- `String.prototype.trim`. -/
def trim (s : Str) : Str := trimEnd (trimStart s)

/-- `takeToken` in protocol.ts: `/^(\S+)(?:\s+([\s\S]*))?$/` applied to `input.trimStart()`.
Returns the first maximal run of non-white-space and the text after the white space that follows it. -/
def takeToken (input : Str) : Option (Str × Str) :=
  match trimStart input with
  | [] => none
  | s =>
    let v := s.takeWhile (fun c => !isWs c)
    some (v, (s.drop v.length).dropWhile isWs)

/-- `isIdentifier` in types.ts: `/^[a-z0-9][a-z0-9-]{0,62}$/`. -/
def isIdentifier : Str → Bool
  | [] => false
  | c :: cs =>
    (('a' ≤ c && c ≤ 'z') || ('0' ≤ c && c ≤ '9')) && cs.length ≤ 62 &&
    cs.all (fun d => ('a' ≤ d && d ≤ 'z') || ('0' ≤ d && d ≤ '9') || d == '-')

/-- `supportedRoles` in types.ts. -/
def supportedRoles : List Str :=
  ["implementation", "reviewer", "designer", "architect", "maintainer"].map lit

/-- JavaScript `String.prototype.split(sep)` for a single-character separator. -/
def splitOn (sep : Char) : Str → List Str
  | [] => [[]]
  | c :: cs =>
    match splitOn sep cs with
    | [] => [[]]
    | h :: t => if c == sep then [] :: h :: t else (c :: h) :: t

/-! ## Command grammar (`parseCommand`) -/

/-- `IssueCommentCommand` in types.ts. -/
structure Command where
  role : Str
  stack : Str
  mcps : List Str
  instruction : Str
  deriving DecidableEq, Repr

/-- State returned by the option loop of `parseCommand`.
`seen` is a proof-only witness (the option names consumed, in order); it is not in the TS code
and does not influence any other component. -/
structure Opts where
  stack : Option Str
  mcps : Option (List Str)
  rest : Str
  seen : List Str

/-! ### Facts used for termination and in proofs -/

theorem dropWhile_head_not {α : Type} (p : α → Bool) :
    ∀ (l : List α) {c cs}, l.dropWhile p = c :: cs → p c = false
  | [], c, cs, h => by simp at h
  | a :: l, c, cs, h => by
    by_cases ha : p a = true
    · simp [List.dropWhile, ha] at h
      exact dropWhile_head_not p l h
    · simp [List.dropWhile, ha] at h
      obtain ⟨rfl, _⟩ := h
      simpa using ha

theorem length_dropWhile_le' {α : Type} (p : α → Bool) :
    ∀ l : List α, (l.dropWhile p).length ≤ l.length
  | [] => by simp
  | a :: l => by
    by_cases ha : p a = true
    · simp [List.dropWhile, ha]
      have := length_dropWhile_le' p l
      omega
    · simp [List.dropWhile, ha]

theorem takeToken_value_ne_nil {input v r : Str} (h : takeToken input = some (v, r)) : v ≠ [] := by
  unfold takeToken at h
  generalize hs : trimStart input = s at h
  match s, h with
  | [], h => simp at h
  | c :: cs, h =>
    simp only [Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, _⟩ := h
    have hc : isWs c = false := dropWhile_head_not isWs input hs
    simp [hc]

theorem takeToken_rest_lt {input v r : Str} (h : takeToken input = some (v, r)) :
    r.length < input.length := by
  unfold takeToken at h
  generalize hs : trimStart input = s at h
  match s, h with
  | [], h => simp at h
  | c :: cs, h =>
    simp only [Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨hv, hr⟩ := h
    subst hr
    have hlen : (c :: cs).length ≤ input.length := by
      rw [← hs]; exact length_dropWhile_le' _ _
    have hc : isWs c = false := dropWhile_head_not isWs input hs
    have h3 : 1 ≤ ((c :: cs).takeWhile (fun c => !isWs c)).length := by
      simp [hc]
    have h1 := length_dropWhile_le' isWs (List.drop ((c :: cs).takeWhile (fun c => !isWs c)).length (c :: cs))
    rw [List.length_drop] at h1
    simp only [List.length_cons] at hlen h1 h3 ⊢
    omega

/-- The `while (rest.startsWith("--"))` loop of `parseCommand`, with the option state
(`stack`, `mcps`, both initially `undefined`). Returns `none` where TS returns `null`. -/
def parseOpts (rest : Str) (stack : Option Str) (mcps : Option (List Str)) : Option Opts :=
  if (lit "--").isPrefixOf rest then
    match h1 : takeToken rest with
    | none => none
    | some (opt, r1) =>
      match h2 : takeToken r1 with
      | none => none
      | some (val, r2) =>
        have hlt : r2.length < rest.length := by
          have := takeToken_rest_lt h1
          have := takeToken_rest_lt h2
          omega
        if opt = lit "--stack" ∧ stack = none then
          (parseOpts r2 (some val) mcps).map fun o => { o with seen := opt :: o.seen }
        else if opt = lit "--mcp" ∧ mcps = none then
          let selected := splitOn ',' val
          if selected.isEmpty || selected.any (fun m => !isIdentifier m) ||
              !(decide selected.Nodup) then none
          else (parseOpts r2 stack (some selected)).map fun o => { o with seen := opt :: o.seen }
        else none
  else some { stack, mcps, rest, seen := [] }
termination_by rest.length

/-- `parseCommand` in protocol.ts, for a string body. The second component is the list of
option names consumed (proof witness, see `Opts.seen`). -/
def parseCommandFull (body : Str) : Option (Command × List Str) :=
  let input := trim body
  if !(lit "@claude ").isPrefixOf input then none
  else
    match takeToken (input.drop 8) with
    | none => none
    | some (roleFlag, r1) =>
      if roleFlag ≠ lit "--role" then none
      else
        match takeToken r1 with
        | none => none
        | some (role, r2) =>
          if !(isIdentifier role && supportedRoles.contains role) then none
          else
            match parseOpts r2 none none with
            | none => none
            | some o =>
              let instruction := trim o.rest
              if instruction.isEmpty || !(o.stack.all isIdentifier) then none
              else
                some ({ role
                        stack := o.stack.getD (lit "pstack")
                        mcps := o.mcps.getD [lit "github"]
                        instruction }, o.seen)

/-- `parseCommand` in protocol.ts (string case; the `typeof body !== "string"` case is `none`). -/
def parseCommand (body : Str) : Option Command := (parseCommandFull body).map Prod.fst

/-! ## Authorization gate (`isAuthorizedIssueComment`, `repositoryIdentity`, `dispatch`) -/

/-- The fields of `IssueCommentEvent` (types.ts) that the dispatcher reads.
`none` models a missing/`undefined` field. `commentViaApp` is the result of
`comment.performed_via_github_app != null`: `false` for `null` and for a missing field, `true`
for every other value. -/
structure Event where
  action : Str
  commentId : Option Int
  issueNumber : Option Int
  commentLogin : Option Str
  commentViaApp : Bool
  commentBody : Option Str
  repoFullName : Option Str
  repoOwnerLogin : Option Str

/-- `Number.isSafeInteger(n) && n > 0`. -/
def isSafePositive : Option Int → Bool
  | some n => decide (0 < n) && decide (n ≤ 9007199254740991)
  | none => false

/-- `/^[A-Za-z0-9_.-]+$/`. -/
def isRepoPart (s : Str) : Bool :=
  !s.isEmpty && s.all fun c =>
    ('A' ≤ c && c ≤ 'Z') || ('a' ≤ c && c ≤ 'z') || ('0' ≤ c && c ≤ '9') ||
    c == '_' || c == '.' || c == '-'

/-- `repositoryIdentity` in protocol.ts. -/
def repositoryIdentity (repository owner : Str) : Bool :=
  let parts := splitOn '/' repository
  parts.length == 2 && parts.head? == some owner && parts.all isRepoPart

/-- `isAuthorizedIssueComment` in dispatch.ts. `actor` is `GITHUB_TRIGGERING_ACTOR`: the user who
started this attempt, which on a re-run can differ from the comment author. -/
def isAuthorizedIssueComment (e : Event) (repository owner actor : Str) : Bool :=
  actor == owner &&
  e.action == lit "created" &&
  e.commentLogin == some owner &&
  !e.commentViaApp &&
  isSafePositive e.commentId &&
  isSafePositive e.issueNumber &&
  e.repoOwnerLogin == some owner &&
  e.repoFullName == some repository &&
  repositoryIdentity repository owner

/-- The complete gate: `GITHUB_EVENT_NAME === "issue_comment"` (dispatch) followed by
`isAuthorizedIssueComment`. -/
def gate (eventName : Str) (e : Event) (repository owner actor : Str) : Bool :=
  eventName == lit "issue_comment" && isAuthorizedIssueComment e repository owner actor

/-- The slice of `HarnessConfig` (types.ts) that `dispatch` consults: configured role,
skill-profile (stack) and MCP keys. Tool lists etc. are abstracted away. -/
structure Config where
  roles : List Str
  skills : List Str
  mcps : List Str

/-- Keys of `DEFAULT_CONFIG` (default-config.ts). -/
def defaultConfig : Config :=
  { roles := supportedRoles, skills := [lit "pstack"], mcps := [lit "github"] }

/-- Key checks of `validateConfig` in config.ts. A calling job may offer only some of the roles. -/
def validateConfig (c : Config) : Bool :=
  c.roles.all (fun r => supportedRoles.contains r) &&
  !c.roles.isEmpty &&
  c.skills.all isIdentifier &&
  c.skills.contains (lit "pstack") &&
  c.mcps.all (fun m => m == lit "github")

/-- `resolveSelections` in dispatch.ts, as success/failure (`false` = it throws). -/
def resolveSelections (c : Config) (stack : Str) (mcps : List Str) : Bool :=
  validateConfig c && c.skills.contains stack && !mcps.isEmpty && decide mcps.Nodup &&
  mcps.all (fun m => c.mcps.contains m && m == lit "github")

/-- The relevant GitHub Actions environment of `dispatch` (empty = unset). -/
structure Env where
  eventName : Str
  eventPath : Str
  outputPath : Str
  repository : Str
  owner : Str
  triggeringActor : Str

/-- Result of `dispatch`: `skipped` is `return null`, `failed` is a thrown error,
`emitted r` is a write of `role=<r>\n` to `GITHUB_OUTPUT`. -/
inductive Outcome where
  | skipped
  | failed
  | emitted (role : Str)

/-- The text appended to `GITHUB_OUTPUT`. -/
def Outcome.output : Outcome → Option Str
  | .emitted r => some (lit "role=" ++ r ++ ['\n'])
  | _ => none

/-- `dispatch` in dispatch.ts. `payload = none` is an unparsable event file. -/
def dispatch (cfg : Config) (env : Env) (payload : Option Event) : Outcome :=
  if env.eventPath.isEmpty || env.outputPath.isEmpty || env.repository.isEmpty ||
      env.owner.isEmpty || env.triggeringActor.isEmpty then .failed
  else if env.eventName ≠ lit "issue_comment" then .skipped
  else
    match payload with
    | none => .failed
    | some e =>
      if !isAuthorizedIssueComment e env.repository env.owner env.triggeringActor then .skipped
      else
        match e.commentBody with
        | none => .skipped
        | some body =>
          match parseCommand body with
          | none => .skipped
          | some cmd =>
            if !validateConfig cfg then .failed
            else if !cfg.roles.contains cmd.role then .skipped
            else if !resolveSelections cfg cmd.stack cmd.mcps then .failed
            else .emitted cmd.role

end Proofs
