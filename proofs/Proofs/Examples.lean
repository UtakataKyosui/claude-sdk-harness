import Proofs.Protocol

/-!
# Executable sanity checks (fail the build on mismatch)

A few concrete inputs evaluated by the compiler; the complete shared table lives in
`fixtures/protocol-cases.json` and is checked by `lake exe differential`.
-/

namespace Proofs

private def parseS (s : String) : Option (String × String × List String × String) :=
  (parseCommand s.toList).map fun c =>
    (c.role.asString, c.stack.asString, c.mcps.map List.asString, c.instruction.asString)

#guard parseS "@claude --role reviewer Summarize" == some ("reviewer", "pstack", ["github"], "Summarize")
#guard parseS "@claude --role implementation --stack pstack --mcp github,extra-mcp Do it" ==
  some ("implementation", "pstack", ["github", "extra-mcp"], "Do it")
#guard parseS "@claude --role reviewer --stack a --stack b x" == none
#guard parseS "@claude --role reviewer --mcp github --mcp github x" == none
#guard parseS "@claude --role reviewer --stack a --mcp github --stack b x" == none
#guard parseS "@claude --role reviewer --role reviewer x" == none
#guard parseS "@claude --role reviewer --unknown v x" == none
#guard parseS "@claude --role reviewer --mcp github,github x" == none
#guard parseS "@claude --role ad-hoc-role x" == none
#guard parseS "@claude --role reviewer a\nrole=architect" ==
  some ("reviewer", "pstack", ["github"], "a\nrole=architect")

end Proofs
