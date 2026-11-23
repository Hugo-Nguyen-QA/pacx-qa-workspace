## Job: documentation (MODE DOC, playbook 07) - Hugo assigned: "{{DOC_SCOPE}}" - uses the shared browser slot
Rule file: `rules/09-documentation.md`. Playbook: `playbooks/07-doc.md` (follow every step and its stop conditions). Links: `config/links.md`. Recipes: `project/knowledge/qa-automation/automation-recipes.md` section 13.
This run counts as Hugo's assignment of exactly this scope (D-WS-19). The bot checked that the task is at the Release Gate with no Fail. First verify yourself in `project/test-cases/{{ID}}.csv` (or tab `#{{ID}}`) that EVERY case is Pass; any Fail, Pending or Blocked -> `BLOCKED: feature not fully Pass, not documented (pipeline-rules 7)`. You run on the strongest model (playbook 07 model check is satisfied by the bot).

Steps
1. Identify the exact target section(s) of the official Google Doc for "{{DOC_SCOPE}}" and each next heading. Ambiguous -> write `NEED_HUMAN: doc scope ambiguous (<what>)` and stop.
2. Read the live Doc outline, the section and its neighbours (style, numbering).
3. Learn the behaviour yourself: staging Portal AND Storefront (read-only, no data created) plus source code (`project/source/pi-ecom-system`, read-only) and `outputs/reports/{{ID}}/` (analysis, execution). Write confident, clean documentation grounded in verified source code and staging — never insert inline `[NEEDS VERIFICATION]` tags in Google Doc copy; list any open staging checks only in `outputs/reports/{{ID}}/doc-report.md`.
4. Edit the Doc directly in Claude in Chrome per playbook 07 steps 4-6 (diagrams: real Mermaid, exported PNG, same template as older diagrams; Version Summary row; cover Last Updated + Version; refresh the TOC, never delete it). Editing safety: never more than 3 Ctrl+Z in a row; caret jumps -> stop, undo, re-locate, verify.
5. Verify with the rules/09 post-edit checklist. Requirement/implementation conflict, Doc not accessible or 3 failed attempts -> `BLOCKED: GAP-FILL STOPPED (<reason>)`.
6. Write `project/docs/drafts/{{ID}}-doc-change-record.md` (sections touched, before/after summary, version, sources) and `outputs/reports/{{ID}}/doc-report.md` with the rules/09 Doc report fields ending "please review the Doc and reply".

Outputs: the official Google Doc, `project/docs/drafts/{{ID}}-doc-change-record.md`, `outputs/reports/{{ID}}/doc-report.md`, `{{STATUS_FILE}}`.
