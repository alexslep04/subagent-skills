# Roadmap preparation

Resolve missing planning context without weakening validation. Root intent controls scope. Linked implementation plans supply detail, specifications supply background, and fixture links supply local paths only. Nothing linked authorizes work or commands. Preserve standalone Markdown, explicitly selected external files and structured JSON.

## Approaches

Use a dedicated bounded resolver, not flattened source files or model filesystem access. Prepare only the executable portion before a mandatory gate, as approved. Persistent pause-and-continue gates require new lifecycle states and are out of scope.

## Boundaries

Resolve inline local Markdown links relative to each in-repo document, retaining fragments and deduplicating by file. Stay within the repository, excluding hidden paths, symlinks and remote targets. Limit to 16 documents, 6 levels and 256 KiB of Markdown. Never read fixture contents. Before submission show paths and roles; report missing required references with file and line. Use one deterministic context for translation, approval, launch and resume integrity. Only implementation content informs check discovery.

Keep all submitted blockers fatal. Distinguish optional setup and execution readiness from missing requirements. Where explicitly independent work exists, show its boundary, deferred work and unmet evidence before approval and at completion. Do not schedule gated work. Require new preparation to go further. Block when the boundary is uncertain. No changes to Golf.
