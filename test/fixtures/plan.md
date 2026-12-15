# Export summary

1. Add a summary formatter in `src/format.ts`. Empty input must return an empty string. Run the `unit` check.
2. After the formatter, expose it in `src/index.ts`. A consumer must import it from the package root. Run `unit` again.

Complete when the `build` check passes and both acceptance criteria hold.
