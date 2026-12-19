# Project execution mode

Opt in via setup, alongside fallback approval. Keep bounded behavior for absent settings and old checkpoints. Show the mode at launch. An exhausted run can separately opt in for that run only after the existing recovery checks. Never silently change provider, tools, checks or project defaults.

## Approaches

Unbounded retries can loop forever. A fixed cap stops improving work. Use the approved progress-based approach: track the best number of approved task checks passed and comparable test failure counts, not file churn or agent claims. Three stalled attempts switch to an authorized fallback, or stop if none. Three more stalled fallback attempts require human intervention. Return to the original worker at each task. No raw logs, new dependencies, weakened scope, readiness, approval, checkpoint or review rules.
