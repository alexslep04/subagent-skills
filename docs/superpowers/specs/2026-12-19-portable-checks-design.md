# Portable verification

Validate plans without installing their toolchains. Only execution needs the tools. Preserve the existing approval, snapshot, review and resume boundaries.

## Approaches

Adding Swift to the fixed list misses parameterized checks and platform differences. The approved approach keeps a small registry of strict recognizers and uses existing project settings for custom executable/argv pairs. No plugin API, shell parser, extra dependencies or remote execution.

## Behavior

Propose unit for one unambiguous test runner, including swift test with an optional safe relative --package-path, even before creation. Fall back to root or nested Package.swift metadata. Independently propose ios for a strict xcodebuild test project/workspace, scheme and simulator destination. Support continued lines and a literal $SIMULATOR_UDID placeholder, not general interpolation. Reject ambiguous inputs, traversal and shell syntax. Configured IDs win; expose the existing settings path and document examples.

Map IDs by stage. Validation reports requirements and local blockers without running tests. Check platform, executable and required environment before launch and again at execution. Defer future files to their stage. Never count missing or empty checks as passed. Only a successful process exit supplies passing evidence. Keep custom commands local and reviewable.
