## Job: bug draft for Fail case {{CASE_NO}} (MODE LEAD, playbook 05)
Rule files: `rules/08-bugs-retest.md`; skill `diagnosing-bugs` allowed. Inputs: check `outputs/bugs/{{ID}}/BUG_{{TODAY}}_case{{CASE_NO}}.md` first if pre-drafted at 0 tokens, plus `outputs/reports/{{ID}}/execution*.md`, `project/test-cases/{{ID}}.csv` row {{CASE_NO}}, `outputs/evidence/{{ID}}/`, `{{TASK_DIR}}\fails.json`.

Investigate (read-only source), reproduce from the evidence, find the likely root-cause area WITHOUT claiming a root cause you did not prove. A bug is not permission to fix code. Draft in English: title, environment + version, steps, expected, actual, evidence filenames, severity with reason, suspected area (file paths), regression risk.

Output: `outputs/bugs/{{ID}}/BUG_{{TODAY}}_case{{CASE_NO}}.md` (Hugo sends it; you never send) and `{{STATUS_FILE}}`.
