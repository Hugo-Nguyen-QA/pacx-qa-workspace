## Job: analyze module `{{MODULE_KEY}}` (MODE LEAD, playbook 02 step 0)
Rule file: `rules/05-analysis.md`. Read `outputs/reports/{{ID}}/card-summary.md` first.
Your module (JSON): {{MODULE_JSON}}

Read the fresh source of this module only (read-only; `project/source/pi-ecom-system`). Return the flow chain (entry -> service -> data -> response/UI), validations and limits (min/max/format), permissions and roles, error paths, side effects (emails, jobs, DB), callers and adjacent areas, and gaps (`[NEEDS VERIFICATION]`, `[TRACEABILITY GAP]`, requirement vs implementation mismatch). Source describes implementation, it does not prove correctness. Do not conclude "no callers / no impact" from graphify.

Output file `outputs/reports/{{ID}}/parts/analyze-{{MODULE_KEY}}.md`, sections: Flow chain, Validations, Permissions, Error paths, Callers and adjacent areas, Gaps, Suggested test ideas (technique per idea: EP, BVA, Decision Table, State Transition). Max 150 lines, cite file paths with line numbers.

Outputs: that file and `{{STATUS_FILE}}`.
