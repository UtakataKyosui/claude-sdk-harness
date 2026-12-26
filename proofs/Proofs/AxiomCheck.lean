import Lean
import Proofs.Theorems

/-!
# Axiom audit

`#check_axioms` fails the build when a declaration depends on any axiom outside the standard
three (`propext`, `Classical.choice`, `Quot.sound`). `sorryAx` (from `sorry`), any user `axiom`,
and `Lean.ofReduceBool` (from `native_decide`) are all rejected by this rule.
-/

open Lean Elab Command

namespace Proofs

/-- The only axioms the proofs may depend on. -/
def allowedAxioms : List Name := [`propext, `Classical.choice, `Quot.sound]

/-- `#check_axioms thm₁ thm₂ ...`: print and check the axioms of the given declarations. -/
elab "#check_axioms " ids:ident* : command => do
  for id in ids do
    let n ← liftCoreM <| realizeGlobalConstNoOverloadWithInfo id
    let axs ← liftCoreM <| collectAxioms n
    let bad := axs.filter fun a => !allowedAxioms.contains a
    logInfo m!"'{n}' depends on axioms: {axs.toList}"
    unless bad.isEmpty do
      throwErrorAt id m!"'{n}' depends on disallowed axioms: {bad.toList}"

/-- `#check_all_axioms Proofs`: check every theorem and definition in the given namespace. -/
elab "#check_all_axioms " ns:ident : command => do
  let env ← getEnv
  let pre := ns.getId
  let names := env.constants.fold (init := (#[] : Array Name)) fun acc n ci =>
    if pre.isPrefixOf n && !n.isInternal && (ci matches .thmInfo _ | .defnInfo _) then acc.push n else acc
  let mut used : Array Name := #[]
  for n in names do
    let axs ← liftCoreM <| collectAxioms n
    for a in axs do
      unless used.contains a do used := used.push a
      unless allowedAxioms.contains a do
        throwErrorAt ns m!"'{n}' depends on disallowed axiom '{a}'"
  logInfo m!"checked {names.size} declarations under '{pre}'; axioms used: {used.toList}"

end Proofs

#check_axioms Proofs.parse_role_mem Proofs.parse_role_identifier Proofs.parse_role_is_second_token
  Proofs.parse_requires_mention Proofs.parse_instruction_nonempty Proofs.parse_stack_identifier
  Proofs.parse_mcps_valid Proofs.parse_no_duplicate_options Proofs.parse_only_known_options
  Proofs.opts_duplicate_stack_rejected Proofs.opts_duplicate_mcp_rejected
  Proofs.opts_unknown_rejected Proofs.opts_missing_value_rejected
  Proofs.opts_malformed_mcp_rejected
  Proofs.gate_sound Proofs.gate_rejects_other_action Proofs.gate_rejects_other_event
  Proofs.gate_rejects_other_author Proofs.gate_rejects_app_comment Proofs.gate_org_never_accepts
  Proofs.dispatch_emitted_sound Proofs.dispatch_output_fixed Proofs.dispatch_outputs_single_line
  Proofs.gate_ignores_body Proofs.dispatch_org_never_emits Proofs.dispatch_wrong_event_never_emits
  Proofs.dispatch_app_comment_never_emits Proofs.gate_rejects_other_actor
  Proofs.dispatch_other_actor_never_emits

#check_all_axioms Proofs
