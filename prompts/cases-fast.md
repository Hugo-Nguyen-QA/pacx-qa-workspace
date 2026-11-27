## Job: fast consolidated test-case design & lane plan (MODE TESTCASE - single-pass)
You are replacing `cases-worker` x3 + `cases-merge` + `review-cases` in ONE crisp, high-signal pass.
Inputs: `outputs/reports/{{ID}}/analysis.md`, `outputs/reports/{{ID}}/card-summary.md`, `{{TASK_DIR}}/plan.json`, and `{{TASK_DIR}}/reuse-candidates.md` (if present). Do NOT scan unrelated old CSVs.

Steps
1. Design **15 to 35 concise, non-redundant, risk-based test cases** (strictly covering every AC valid + negative + boundary/hard case, every `Not handled by code` risk, Pairwise for 3+ factor combinations, Multi-Org isolation + Individual regression when relevant (`TC-18`), and API contracts). Avoid bloated repetitive permutations.
2. Put `Backend Function` cases first, then `Frontend` (`TC-11`), ordered valid -> edge/boundary -> negative/error -> related smoke (<= 1/3), numbered `1..N` (`TC-05`).
3. Follow mandatory CSV schema (`TC-04..TC-10`):
   - Exact 12 columns: `No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note`
   - New cases: `Result Test = Pending`, `Actual Result = -`, `Browser/Device = -`, `Status = Open`, `Proof = -`, `Severity = Critical|High|Medium|Low`
   - `Test Description` starts with `"Validate "`; `Expected Result` starts with `"The system should "` or `"The API should return "`
   - `Test Scenario` = 1-2 sentence narrative (actor + full UI path/API call + action, NO `Precondition:`/`Steps:`/`Verify:`, NO `1. 2.`)
   - NO real PII (`TC-09`) and NO internal tags (`[NEEDS VERIFICATION]`, `EXEC:`, `MISMATCH`, `TODO`) in CSV cells; technique (`EP`, `BVA`, `Decision Table`, `State Transition`, `Pairwise`, `Error Guessing`, `White-Box Gap`, `API`) at the start of `Note`.
4. Write:
   - `project/test-cases/{{ID}}.csv`
   - `outputs/reports/{{ID}}/plan.md` (reuse/new summary, AC x technique & Depth matrix, assumptions for Gate 2)
   - `{{TASK_DIR}}/lanes.json` (`{"storefront":[..],"admin":[..],"api":[..]}` covering every `1..N`; `api` = `"The API should return..."` provable by API request alone; `storefront` = Storefront browser UI only; unsure = `admin`)
   - When `lanes.api` is non-empty, write runnable request specs into `{{TASK_DIR}}/api-specs.json` (`[{"no":1,"role":"corporate","requests":[{"name":"...","method":"GET","path":"/customer/orders","expect":"200","auth":true}]}]`) so API tests execute at 0 AI tokens.
5. Run `node S:/work-space/pacx-qa-workspace/dist/tools/csv-tool.js fix {{ID}}` to normalize numbering/ordering and verify `errors: []`. Fix any lint errors before finishing.

Outputs: `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/plan.md`, `{{TASK_DIR}}/lanes.json`, `{{STATUS_FILE}}`.
