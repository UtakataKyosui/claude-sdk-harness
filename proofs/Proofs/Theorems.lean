import Proofs.Parser

/-!
# Security theorems about the model of `protocol.ts` / `dispatch.ts`

All statements are about the Lean model in `Proofs.Protocol`, not about the TypeScript itself.
-/

namespace Proofs

/-! ## Command grammar -/

/-- What a successful parse tells us about the input. Every later theorem is derived from it. -/
theorem parseCommandFull_spec {b : Str} {c : Command} {seen : List Str}
    (h : parseCommandFull b = some (c, seen)) :
    (lit "@claude ").isPrefixOf (trim b) = true ∧
    ∃ r1 r2 o,
      takeToken ((trim b).drop 8) = some (lit "--role", r1) ∧
      takeToken r1 = some (c.role, r2) ∧
      isIdentifier c.role = true ∧ c.role ∈ supportedRoles ∧
      parseOpts r2 none none = some o ∧
      c.instruction = trim o.rest ∧ c.instruction ≠ [] ∧
      c.stack = o.stack.getD (lit "pstack") ∧
      c.mcps = o.mcps.getD [lit "github"] ∧
      seen = o.seen ∧
      (∀ s, o.stack = some s → isIdentifier s = true) := by
  unfold parseCommandFull at h
  dsimp only at h
  split at h
  · simp at h
  · rename_i hpre
    split at h
    · simp at h
    · rename_i t1 r1 h1
      split at h
      · simp at h
      · rename_i hflag
        split at h
        · simp at h
        · rename_i role r2 h2
          split at h
          · simp at h
          · rename_i hrole
            split at h
            · simp at h
            · rename_i o ho
              split at h
              · simp at h
              · rename_i hcond
                simp only [Option.some.injEq, Prod.mk.injEq] at h
                obtain ⟨rfl, rfl⟩ := h
                simp only [Bool.or_eq_true, not_or, Bool.not_eq_true, Bool.not_eq_true'] at hcond
                obtain ⟨hne, hst⟩ := hcond
                simp only [Bool.not_eq_true'] at hrole
                simp only [Bool.not_eq_true'] at hpre
                simp only [Bool.not_eq_false] at hrole hpre hst
                simp only [Bool.and_eq_true, List.contains_iff_mem] at hrole
                have hflag' : t1 = lit "--role" := Classical.not_not.mp hflag
                subst hflag'
                refine ⟨by simpa using hpre, _, _, o, ?_, h2, hrole.1, hrole.2, ho, rfl, ?_, rfl, rfl, rfl, ?_⟩
                · simpa using h1
                · simpa using hne
                · intro s hs
                  simpa [hs] using hst

theorem parseCommand_some {b : Str} {c : Command} (h : parseCommand b = some c) :
    ∃ seen, parseCommandFull b = some (c, seen) := by
  unfold parseCommand at h
  cases hf : parseCommandFull b with
  | none => simp [hf] at h
  | some p =>
    obtain ⟨c', s⟩ := p
    simp only [hf, Option.map_some, Option.some.injEq] at h
    subst h
    exact ⟨s, rfl⟩

/-- (T1) A parsed command always names one of the five configured roles. -/
theorem parse_role_mem {b : Str} {c : Command} (h : parseCommand b = some c) :
    c.role ∈ supportedRoles := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  obtain ⟨_, r1, r2, o, h1, h2, hid, hrm, _⟩ := parseCommandFull_spec hf
  exact hrm

/-- (T1') The role is an identifier. -/
theorem parse_role_identifier {b : Str} {c : Command} (h : parseCommand b = some c) :
    isIdentifier c.role = true := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  obtain ⟨_, r1, r2, o, h1, h2, hid, _⟩ := parseCommandFull_spec hf
  exact hid

/-- (T2) The role is the second token of the (trimmed) comment, directly after `@claude --role`.
It is determined by those two tokens only; the instruction text cannot influence it. -/
theorem parse_role_is_second_token {b : Str} {c : Command} (h : parseCommand b = some c) :
    ∃ r1 r2, takeToken ((trim b).drop 8) = some (lit "--role", r1) ∧
      takeToken r1 = some (c.role, r2) := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  obtain ⟨_, r1, r2, o, h1, h2, _⟩ := parseCommandFull_spec hf
  exact ⟨r1, r2, h1, h2⟩

/-- (T3) A parsed command starts with the literal `@claude ` (after trimming). -/
theorem parse_requires_mention {b : Str} {c : Command} (h : parseCommand b = some c) :
    (lit "@claude ").isPrefixOf (trim b) = true := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  exact (parseCommandFull_spec hf).1

/-- (T4) The instruction of a parsed command is non-empty. -/
theorem parse_instruction_nonempty {b : Str} {c : Command} (h : parseCommand b = some c) :
    c.instruction ≠ [] := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  obtain ⟨_, r1, r2, o, h1, h2, hid, hrm, hop, hinst, hne, _⟩ := parseCommandFull_spec hf
  exact hne

/-- (T5) A parsed command's stack is an identifier (the default `pstack` or a validated token). -/
theorem parse_stack_identifier {b : Str} {c : Command} (h : parseCommand b = some c) :
    isIdentifier c.stack = true := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  obtain ⟨_, r1, r2, o, h1, h2, hid, hrm, hop, hinst, hne, hst, hmc, hs, hsid⟩ :=
    parseCommandFull_spec hf
  rw [hst]
  cases ho : o.stack with
  | none => decide
  | some s => exact hsid s ho

/-- (T6) A parsed command's MCP list is non-empty, made of identifiers, and has no duplicates. -/
theorem parse_mcps_valid {b : Str} {c : Command} (h : parseCommand b = some c) :
    ValidMcps c.mcps := by
  obtain ⟨seen, hf⟩ := parseCommand_some h
  obtain ⟨_, r1, r2, o, h1, h2, hid, hrm, hop, hinst, hne, hst, hmc, hs, hsid⟩ :=
    parseCommandFull_spec hf
  obtain ⟨_, _, _, _, hmcps⟩ := parseOpts_inv _ _ _ _ _ rfl hop
  rw [hmc]
  rcases hmcps with h | ⟨_, l, hl, hv⟩
  · rw [h]; refine ⟨by simp, ?_, by simp⟩; intro m hm; simp at hm; subst hm; decide
  · rw [hl]; exact hv

/-- (T7) Duplicate options are rejected: the options consumed by a successful parse are
pairwise distinct. -/
theorem parse_no_duplicate_options {b : Str} {c : Command} {seen : List Str}
    (h : parseCommandFull b = some (c, seen)) : seen.Nodup := by
  obtain ⟨_, r1, r2, o, h1, h2, hid, hrm, hop, hinst, hne, hst, hmc, hs, hsid⟩ :=
    parseCommandFull_spec h
  obtain ⟨hnd, _⟩ := parseOpts_inv _ _ _ _ _ rfl hop
  rw [hs]; exact hnd

/-- (T8) Unknown options are rejected: every option consumed by a successful parse is
`--stack` or `--mcp`. In particular a second `--role`, and any `--foo`, makes the parse fail. -/
theorem parse_only_known_options {b : Str} {c : Command} {seen : List Str}
    (h : parseCommandFull b = some (c, seen)) :
    ∀ x ∈ seen, x = lit "--stack" ∨ x = lit "--mcp" := by
  obtain ⟨_, r1, r2, o, h1, h2, hid, hrm, hop, hinst, hne, hst, hmc, hs, hsid⟩ :=
    parseCommandFull_spec h
  obtain ⟨_, hk, _⟩ := parseOpts_inv _ _ _ _ _ rfl hop
  rw [hs]; exact hk

/-! ## Authorization gate -/

/-- (T9) The gate accepts only a `created` `issue_comment` event whose author login is exactly
the repository owner, that no GitHub App posted, whose repository identity is consistent with
that owner, and whose run the owner started. -/
theorem gate_sound {en : Str} {e : Event} {repository owner actor : Str}
    (h : gate en e repository owner actor = true) :
    en = lit "issue_comment" ∧ e.action = lit "created" ∧ e.commentLogin = some owner ∧
    e.commentViaApp = false ∧ e.repoOwnerLogin = some owner ∧ e.repoFullName = some repository ∧
    repositoryIdentity repository owner = true ∧ actor = owner := by
  simp only [gate, isAuthorizedIssueComment, Bool.and_eq_true, beq_iff_eq,
    Bool.not_eq_true'] at h
  obtain ⟨hen, ⟨⟨⟨⟨⟨⟨⟨hact, ha⟩, hl⟩, hv⟩, _⟩, _⟩, ho⟩, hf⟩, hr⟩ := h
  exact ⟨hen, ha, hl, hv, ho, hf, hr, hact⟩

/-- (T10) A different action (`edited`, `deleted`, ...) is rejected. -/
theorem gate_rejects_other_action {en : Str} {e : Event} {repository owner actor : Str}
    (h : e.action ≠ lit "created") : gate en e repository owner actor = false := by
  cases hg : gate en e repository owner actor
  · rfl
  · exact absurd (gate_sound hg).2.1 h

/-- (T11) A different event name is rejected. -/
theorem gate_rejects_other_event {en : Str} {e : Event} {repository owner actor : Str}
    (h : en ≠ lit "issue_comment") : gate en e repository owner actor = false := by
  cases hg : gate en e repository owner actor
  · rfl
  · exact absurd (gate_sound hg).1 h

/-- (T12) A comment author that is not exactly the owner login (including a different case,
or a missing author) is rejected. -/
theorem gate_rejects_other_author {en : Str} {e : Event} {repository owner actor : Str}
    (h : e.commentLogin ≠ some owner) : gate en e repository owner actor = false := by
  cases hg : gate en e repository owner actor
  · rfl
  · exact absurd (gate_sound hg).2.2.1 h

/-- (T20) A comment that a GitHub App posted is rejected, even when its author login is the owner. -/
theorem gate_rejects_app_comment {en : Str} {e : Event} {repository owner actor : Str}
    (h : e.commentViaApp = true) : gate en e repository owner actor = false := by
  cases hg : gate en e repository owner actor
  · rfl
  · have hv := (gate_sound hg).2.2.2.1
    rw [h] at hv
    cases hv

/-- (T22) A run that anyone other than the owner started is rejected, even for the owner's comment.
A re-run by a collaborator keeps the original event and differs only in this value. -/
theorem gate_rejects_other_actor {en : Str} {e : Event} {repository owner actor : Str}
    (h : actor ≠ owner) : gate en e repository owner actor = false := by
  cases hg : gate en e repository owner actor
  · rfl
  · exact absurd (gate_sound hg).2.2.2.2.2.2.2 h

/-- (T13) Organization-owned repositories: if the owner is an organization login, and GitHub
user logins and organization logins are disjoint, then no comment written by a user passes the
gate. (`isUser`/`isOrg` are abstract predicates; the gate compares logins with `=`, which is
stricter than GitHub's case-insensitive identity, so disjointness is the only assumption.) -/
theorem gate_org_never_accepts (isUser isOrg : Str → Prop)
    (hdisj : ∀ l, isOrg l → ¬ isUser l)
    {en : Str} {e : Event} {repository owner actor : Str}
    (howner : isOrg owner) (hauthor : ∀ l, e.commentLogin = some l → isUser l) :
    gate en e repository owner actor = false := by
  cases hg : gate en e repository owner actor
  · rfl
  · exact absurd (hauthor owner (gate_sound hg).2.2.1) (hdisj owner howner)

/-! ## Dispatcher output -/

/-- The only strings the dispatcher can append to `GITHUB_OUTPUT`. -/
def dispatchOutputs : List Str :=
  supportedRoles.map fun r => lit "role=" ++ r ++ ['\n']

/-- (T14) Whatever is emitted came from a command that passed the gate and the parser, and its
role is one of the five configured roles. -/
theorem dispatch_emitted_sound {cfg : Config} {env : Env} {p : Option Event} {r : Str}
    (h : dispatch cfg env p = .emitted r) :
    r ∈ supportedRoles ∧
    ∃ e body c, p = some e ∧ gate env.eventName e env.repository env.owner env.triggeringActor = true ∧
      e.commentBody = some body ∧ parseCommand body = some c ∧ c.role = r := by
  unfold dispatch at h
  split at h
  · simp at h
  · rename_i hne
    split at h
    · simp at h
    · rename_i hev
      split at h
      · simp at h
      · rename_i _ e
        split at h
        · simp at h
        · rename_i hauth
          split at h
          · simp at h
          · rename_i body hb
            split at h
            · simp at h
            · rename_i c hc
              split at h
              · simp at h
              · split at h
                · simp at h
                · split at h
                  · simp at h
                  · simp only [Outcome.emitted.injEq] at h
                    subst h
                    refine ⟨parse_role_mem hc, e, body, c, rfl, ?_, hb, hc, rfl⟩
                    simp only [Bool.not_eq_true', ne_eq, Bool.not_eq_false] at hauth hev
                    simp only [gate, hauth, Bool.and_true, beq_iff_eq]
                    exact Classical.not_not.mp hev

/-- (T15) The bytes appended to `GITHUB_OUTPUT` are always exactly `role=<r>\n` for one of the
five configured roles `r`. Hence no instruction text, newline, or workflow command from the
comment can reach the output: the output ranges over a fixed five-element set. -/
theorem dispatch_output_fixed {cfg : Config} {env : Env} {p : Option Event} {o : Str}
    (h : (dispatch cfg env p).output = some o) : o ∈ dispatchOutputs := by
  cases hd : dispatch cfg env p with
  | skipped => simp [hd, Outcome.output] at h
  | failed => simp [hd, Outcome.output] at h
  | emitted r =>
    simp only [hd, Outcome.output, Option.some.injEq] at h
    subst h
    obtain ⟨hr, _⟩ := dispatch_emitted_sound hd
    unfold dispatchOutputs
    exact List.mem_map.mpr ⟨r, hr, rfl⟩

/-- (T16) Every possible output is a single line: exactly one newline, at the end, and the
text before `=` is the fixed key `role`. -/
theorem dispatch_outputs_single_line :
    ∀ o ∈ dispatchOutputs, o.count '\n' = 1 ∧ o.getLast? = some '\n' ∧
      (lit "role=").isPrefixOf o = true := by
  decide

/-- (T17) The gate decision does not depend on the comment body, so instruction text can never
make an unauthorized event pass. -/
theorem gate_ignores_body (en : Str) (e : Event) (body : Option Str) (repository owner actor : Str) :
    gate en { e with commentBody := body } repository owner actor = gate en e repository owner actor := by
  rfl

/-- (T18) Organization-owned repositories never emit an output for a user-authored comment. -/
theorem dispatch_org_never_emits (isUser isOrg : Str → Prop)
    (hdisj : ∀ l, isOrg l → ¬ isUser l)
    {cfg : Config} {env : Env} {e : Event}
    (howner : isOrg env.owner) (hauthor : ∀ l, e.commentLogin = some l → isUser l) :
    ∀ r, dispatch cfg env (some e) ≠ .emitted r := by
  intro r h
  obtain ⟨_, e', _, _, hp, hg, _⟩ := dispatch_emitted_sound h
  have he : e' = e := (Option.some.inj hp).symm
  subst he
  have := gate_org_never_accepts isUser isOrg hdisj howner hauthor
    (en := env.eventName) (repository := env.repository) (actor := env.triggeringActor)
  rw [this] at hg
  cases hg

/-- (T19) A wrong event name never emits (the dispatcher returns before reading the payload). -/
theorem dispatch_wrong_event_never_emits {cfg : Config} {env : Env} {p : Option Event}
    (h : env.eventName ≠ lit "issue_comment") : ∀ r, dispatch cfg env p ≠ .emitted r := by
  intro r hd
  obtain ⟨_, _, _, _, _, hg, _⟩ := dispatch_emitted_sound hd
  exact absurd (gate_sound hg).1 h

/-- (T21) A comment that a GitHub App posted never emits an output. -/
theorem dispatch_app_comment_never_emits {cfg : Config} {env : Env} {e : Event}
    (h : e.commentViaApp = true) : ∀ r, dispatch cfg env (some e) ≠ .emitted r := by
  intro r hd
  obtain ⟨_, e', _, _, hp, hg, _⟩ := dispatch_emitted_sound hd
  have he : e' = e := (Option.some.inj hp).symm
  subst he
  rw [gate_rejects_app_comment h] at hg
  cases hg

/-- (T23) A run that anyone other than the owner started never emits an output. -/
theorem dispatch_other_actor_never_emits {cfg : Config} {env : Env} {p : Option Event}
    (h : env.triggeringActor ≠ env.owner) : ∀ r, dispatch cfg env p ≠ .emitted r := by
  intro r hd
  obtain ⟨_, _, _, _, _, hg, _⟩ := dispatch_emitted_sound hd
  rw [gate_rejects_other_actor h] at hg
  cases hg

end Proofs
