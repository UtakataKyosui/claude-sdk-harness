[package]
name = "claude_sdk_harness"
edition = "v0.13.3"
version = "0.1.0"

[dependencies]
ael = { path = ".gen/ael" }
packs = { path = ".gen/packs" }

[ael]
# Sample code that the reviewer evaluation shows to the model. It is not part of the harness.
ignore = [".github/agent/eval/cases/**"]
