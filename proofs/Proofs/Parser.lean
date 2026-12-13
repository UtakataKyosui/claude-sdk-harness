import Proofs.Protocol

/-!
# Theorems about the command grammar (`parseCommand`)
-/

namespace Proofs

/-- The option list accepted by the model must be valid: non-empty, identifiers, no duplicates. -/
def ValidMcps (l : List Str) : Prop :=
  l ≠ [] ∧ (∀ m ∈ l, isIdentifier m = true) ∧ l.Nodup

/-! ### Loop (`parseOpts`) -/

/-- The loop stops (and keeps its state) when the rest does not start with `--`. -/
theorem parseOpts_stop {rest : Str} {st : Option Str} {mc : Option (List Str)}
    (h : (lit "--").isPrefixOf rest = false) :
    parseOpts rest st mc = some { stack := st, mcps := mc, rest := rest, seen := [] } := by
  rw [parseOpts]; simp [h]

theorem parseOpts_noToken {rest : Str} {st : Option Str} {mc : Option (List Str)}
    (hpre : (lit "--").isPrefixOf rest = true) (h1 : takeToken rest = none) :
    parseOpts rest st mc = none := by
  rw [parseOpts]
  simp only [hpre, if_true]
  split
  · rfl
  · rename_i h; simp [h1] at h

/-- One iteration of the loop. -/
theorem parseOpts_step {rest opt r1 val r2 : Str} {st : Option Str} {mc : Option (List Str)}
    (hpre : (lit "--").isPrefixOf rest = true)
    (h1 : takeToken rest = some (opt, r1)) (h2 : takeToken r1 = some (val, r2)) :
    parseOpts rest st mc =
      if opt = lit "--stack" ∧ st = none then
        (parseOpts r2 (some val) mc).map fun o => { o with seen := opt :: o.seen }
      else if opt = lit "--mcp" ∧ mc = none then
        if (splitOn ',' val).isEmpty || (splitOn ',' val).any (fun m => !isIdentifier m) ||
            !(decide (splitOn ',' val).Nodup) then none
        else (parseOpts r2 st (some (splitOn ',' val))).map fun o => { o with seen := opt :: o.seen }
      else none := by
  rw [parseOpts]
  simp only [hpre, if_true]
  split
  · rename_i h; simp [h1] at h
  · rename_i o1 r1' h
    simp only [h1, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, rfl⟩ := h
    split
    · rename_i h; simp [h2] at h
    · rename_i val' r2' h'
      simp only [h2, Option.some.injEq, Prod.mk.injEq] at h'
      obtain ⟨rfl, rfl⟩ := h'
      simp only [Bool.not_eq_true', Bool.or_eq_true]

theorem lit_stack_ne_mcp : lit "--stack" ≠ lit "--mcp" := by decide

/-- A second `--stack` is rejected, whatever follows. -/
theorem opts_duplicate_stack_rejected {rest opt r1 val r2 st : Str} {mc : Option (List Str)}
    (hpre : (lit "--").isPrefixOf rest = true)
    (h1 : takeToken rest = some (opt, r1)) (h2 : takeToken r1 = some (val, r2))
    (hopt : opt = lit "--stack") :
    parseOpts rest (some st) mc = none := by
  rw [parseOpts_step hpre h1 h2]
  subst hopt
  have := lit_stack_ne_mcp
  simp [this]

/-- A second `--mcp` is rejected, whatever follows. -/
theorem opts_duplicate_mcp_rejected {rest opt r1 val r2 : Str} {st : Option Str} {l : List Str}
    (hpre : (lit "--").isPrefixOf rest = true)
    (h1 : takeToken rest = some (opt, r1)) (h2 : takeToken r1 = some (val, r2))
    (hopt : opt = lit "--mcp") :
    parseOpts rest st (some l) = none := by
  rw [parseOpts_step hpre h1 h2]
  subst hopt
  have := lit_stack_ne_mcp
  simp [Ne.symm this]

/-- Any option other than `--stack` / `--mcp` is rejected. -/
theorem opts_unknown_rejected {rest opt r1 val r2 : Str} {st : Option Str}
    {mc : Option (List Str)}
    (hpre : (lit "--").isPrefixOf rest = true)
    (h1 : takeToken rest = some (opt, r1)) (h2 : takeToken r1 = some (val, r2))
    (hs : opt ≠ lit "--stack") (hm : opt ≠ lit "--mcp") :
    parseOpts rest st mc = none := by
  rw [parseOpts_step hpre h1 h2]
  simp [hs, hm]

/-- An option without a value is rejected. -/
theorem opts_missing_value_rejected {rest opt r1 : Str} {st : Option Str}
    {mc : Option (List Str)}
    (hpre : (lit "--").isPrefixOf rest = true)
    (h1 : takeToken rest = some (opt, r1)) (hnone : takeToken r1 = none) :
    parseOpts rest st mc = none := by
  rw [parseOpts]
  simp only [hpre, if_true]
  split
  · rfl
  · rename_i o1 r1' h1'
    simp only [h1, Option.some.injEq, Prod.mk.injEq] at h1'
    obtain ⟨rfl, rfl⟩ := h1'
    split
    · rfl
    · rename_i h; simp [hnone] at h

/-- A malformed `--mcp` list (an element that is not an identifier, e.g. `github,` or
`github;echo`) is rejected. -/
theorem opts_malformed_mcp_rejected {rest r1 val r2 : Str} {st : Option Str}
    (hpre : (lit "--").isPrefixOf rest = true)
    (h1 : takeToken rest = some (lit "--mcp", r1)) (h2 : takeToken r1 = some (val, r2))
    (hbad : ∃ m ∈ splitOn ',' val, isIdentifier m = false) :
    parseOpts rest st none = none := by
  obtain ⟨m, hm, hid⟩ := hbad
  rw [parseOpts_step hpre h1 h2]
  have hne := lit_stack_ne_mcp
  have hany : (splitOn ',' val).any (fun m => !isIdentifier m) = true :=
    List.any_eq_true.mpr ⟨m, hm, by simp [hid]⟩
  simp [Ne.symm hne, hany]

/-- Loop invariant: whatever the loop accepts consumed only known options, each at most once,
none of them one that was already set, and any newly set MCP list is valid. -/
theorem parseOpts_inv : ∀ (n : Nat) (rest : Str) (st : Option Str) (mc : Option (List Str)) (o : Opts),
    rest.length = n → parseOpts rest st mc = some o →
    o.seen.Nodup ∧
    (∀ x ∈ o.seen, x = lit "--stack" ∨ x = lit "--mcp") ∧
    (st ≠ none → lit "--stack" ∉ o.seen) ∧
    (mc ≠ none → lit "--mcp" ∉ o.seen) ∧
    (o.mcps = mc ∨ (mc = none ∧ ∃ l, o.mcps = some l ∧ ValidMcps l)) := by
  intro n
  induction n using Nat.strongRecOn with
  | _ n ih =>
    intro rest st mc o hn hp
    by_cases hpre : (lit "--").isPrefixOf rest = true
    · cases h1 : takeToken rest with
      | none => rw [parseOpts_noToken hpre h1] at hp; simp at hp
      | some t1 =>
        obtain ⟨opt, r1⟩ := t1
        cases h2 : takeToken r1 with
        | none => rw [opts_missing_value_rejected hpre h1 h2] at hp; simp at hp
        | some t2 =>
          obtain ⟨val, r2⟩ := t2
          have hl1 := takeToken_rest_lt h1
          have hl2 := takeToken_rest_lt h2
          rw [parseOpts_step hpre h1 h2] at hp
          by_cases hc : opt = lit "--stack" ∧ st = none
          · rw [if_pos hc] at hp
            obtain ⟨hopt, hst⟩ := hc
            simp only [Option.map_eq_some_iff] at hp
            obtain ⟨o', ho', rfl⟩ := hp
            obtain ⟨i1, i2, i3, i4, i5⟩ := ih r2.length (by omega) r2 (some val) mc o' rfl ho'
            refine ⟨?_, ?_, ?_, ?_, ?_⟩
            · simp only [List.nodup_cons]
              exact ⟨hopt ▸ i3 (by simp), i1⟩
            · intro x hx
              simp only [List.mem_cons] at hx
              rcases hx with rfl | hx
              · exact Or.inl hopt
              · exact i2 x hx
            · intro hs
              exact absurd hst hs
            · intro hm
              simp only [List.mem_cons, not_or]
              exact ⟨by rw [hopt]; exact lit_stack_ne_mcp.symm, i4 hm⟩
            · exact i5
          · rw [if_neg hc] at hp
            by_cases hc2 : opt = lit "--mcp" ∧ mc = none
            · rw [if_pos hc2] at hp
              obtain ⟨hopt, hmc⟩ := hc2
              by_cases hbad : ((splitOn ',' val).isEmpty || (splitOn ',' val).any (fun m => !isIdentifier m) ||
                  !(decide (splitOn ',' val).Nodup)) = true
              · rw [if_pos hbad] at hp; simp at hp
              · rw [if_neg hbad] at hp
                simp only [Option.map_eq_some_iff] at hp
                obtain ⟨o', ho', rfl⟩ := hp
                obtain ⟨i1, i2, i3, i4, i5⟩ :=
                  ih r2.length (by omega) r2 st (some (splitOn ',' val)) o' rfl ho'
                have hv : ValidMcps (splitOn ',' val) := by
                  simp at hbad
                  exact ⟨hbad.1.1, hbad.1.2, hbad.2⟩
                refine ⟨?_, ?_, ?_, ?_, ?_⟩
                · simp only [List.nodup_cons]
                  exact ⟨hopt ▸ i4 (by simp), i1⟩
                · intro x hx
                  simp only [List.mem_cons] at hx
                  rcases hx with rfl | hx
                  · exact Or.inr hopt
                  · exact i2 x hx
                · intro hs
                  simp only [List.mem_cons, not_or]
                  exact ⟨by rw [hopt]; exact lit_stack_ne_mcp, i3 hs⟩
                · intro hm
                  exact absurd hmc hm
                · right
                  refine ⟨hmc, ?_⟩
                  rcases i5 with h | ⟨h, _⟩
                  · exact ⟨_, h, hv⟩
                  · simp at h
            · rw [if_neg hc2] at hp; simp at hp
    · have hpre' : (lit "--").isPrefixOf rest = false := Bool.eq_false_iff.mpr hpre
      rw [parseOpts_stop hpre'] at hp
      simp only [Option.some.injEq] at hp
      subst hp
      simp

end Proofs
