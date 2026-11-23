## Job: analyze module `{{MODULE_KEY}}` (MODE LEAD, playbook 02 step 0)
Inputs: read `outputs/reports/{{ID}}/card-summary.md` and `{{TASK_DIR}}\context-pack.md` (and `{{TASK_DIR}}\git-context.txt` if diff needed). Open `rules/05-analysis.md` only if unsure.
Your module (JSON): {{MODULE_JSON}}

Read the fresh source of this module only (read-only; `project/source/pi-ecom-system`). Return the flow chain (entry -> service -> data -> response/UI), validations and limits (min/max/format), permissions and roles, error paths, side effects (emails, jobs, DB), callers and adjacent areas, and gaps (`[NEEDS VERIFICATION]`, `[TRACEABILITY GAP]`, requirement vs implementation mismatch). Source describes implementation, it does not prove correctness. Do not conclude "no callers / no impact" from graphify.

Do not stop at what the code does. Test the code against the business (D-WS-179): what the AC, the card and the staging behaviour of the 4 sites need that the code does NOT handle (missing validation, unhandled error, missing permission check, race, partial failure, side effect forgotten in another module).

Output file `outputs/reports/{{ID}}/parts/analyze-{{MODULE_KEY}}.md`, sections: Flow chain, Validations, Permissions, Error paths, Callers and adjacent areas, Gaps, **Not handled by the code** (each with the risk), **Hard-case ideas** (at least 5, each naming the dimension: roles/org, site, state order, concurrency, interruption, data extreme, time boundary, cross-module side effect, legacy data), Suggested test ideas (technique per idea: EP, BVA, Decision Table, State Transition, Error Guessing). Max 180 lines, cite file paths with line numbers. Self-decide behaviour questions using source + `docs/` + QA standards; avoid creating open questions in `questions/` unless truly ambiguous product scope (and then keep <=3 concise items with decisive Assumptions).

Outputs: that file and `{{STATUS_FILE}}`.
