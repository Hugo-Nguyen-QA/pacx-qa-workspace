## Job: retest plan, round {{ROUND}} (MODE LEAD, playbook 06 step 1) - file lane, no browser
Rule file: `rules/08-bugs-retest.md` (comprehensive retest of the whole affected area, D-309-03). Cases marked Ready for Retest on the Sheet: {{RETEST_CASES}}.
Inputs: check `outputs/reports/{{ID}}/retest-context-r{{ROUND}}.md` first if pre-built at 0 tokens, plus `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/execution.md`, earlier `outputs/reports/{{ID}}/retest-r*.md`, `outputs/bugs/{{ID}}/`, `outputs/reports/{{ID}}/analysis.md`, the fix in `project/source/pi-ecom-system` (read-only: `git -C project/source/pi-ecom-system log/diff/show` since the commit recorded in execution.md).

Steps
1. Read the fix diff first: which files and flows changed, and why.
2. Choose: `rerun` = the failed cases marked Ready for Retest (plus other failed cases the diff clearly fixes), `neighbours` = cases of the same flow/partition around them, `regression` = cases of areas the diff touches (rules/08, regression map `project/knowledge/regression-map.md`).
3. Gap: behaviour the fix introduced that no existing case covers. Draft those as NEW cases in `{{TASK_DIR}}\gap-r{{ROUND}}.csv` (same 12 columns as the CSV, Pending / `-` / Open / `-`, technique named). They need Gate 2 before they run.
4. Write `{{TASK_DIR}}\retest-r{{ROUND}}.json` exactly:
```json
{"task":"{{ID}}","round":{{ROUND}},"rerun":[3,7],"neighbours":[2,4,8],"regression":[15,16],"gapCases":0,"fixCommits":["<sha>"]}
```
   and `outputs/reports/{{ID}}/retest-plan-r{{ROUND}}.md` (diff summary, why each case was chosen, gap cases).

Outputs: `{{TASK_DIR}}\retest-r{{ROUND}}.json`, `outputs/reports/{{ID}}/retest-plan-r{{ROUND}}.md`, `{{TASK_DIR}}\gap-r{{ROUND}}.csv` (only when gap cases exist), `{{STATUS_FILE}}`.
