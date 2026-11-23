## Job: security-audit (Cloudflare security-audit-skill deep audit - READ-ONLY on source repo)
You run a structured, adversarial security audit of `project/source/pi-ecom-system` grounded in the installed Cloudflare Security Audit Skill (`.claude/skills/security-audit/`).

Methodology (read first, in order)
1. Read `.claude/skills/security-audit/SKILL.md`.
2. Read the Cloudflare domain guides matching this codebase (`Node.js/Express + Mongoose + Next.js Storefront + React/Vite Admin Portal`):
   - `.claude/skills/security-audit/ATTACK-CLASSES.md`
   - `.claude/skills/security-audit/WEB-PROTOCOL-AND-AUTH.md` (Express routes, JWT/refresh/cookie auth, Stripe & Xendit webhook HMAC, CORS, rate-limit)
   - `.claude/skills/security-audit/DATA-ISOLATION-AND-LIFECYCLE.md` (Multi-Org BOLA/IDOR, Customer vs Admin separation, Order/XInvoice isolation)
   - `.claude/skills/security-audit/CLIENT-SIDE.md` (Next.js/Vite DOM XSS, token storage, open redirects)
   - `.claude/skills/security-audit/VALIDATION-AND-REPORTING.md` & `.claude/skills/security-audit/report-schema.json`
3. Read `{{SEC_CONTEXT_FILE}}` (pre-collected live staging headers baseline & target focus scope: `{{SEC_SCOPE}}`).

Strict Rules
- `project/source/pi-ecom-system` is strictly READ-ONLY: NEVER modify any file under `project/source/**`.
- Write ALL output artifacts ONLY inside `{{SEC_OUT_DIR}}` (outside `project/source/`):
  - `{{SEC_OUT_DIR}}/coverage-ledger.json`
  - `{{SEC_OUT_DIR}}/findings.json`
  - `{{SEC_OUT_DIR}}/audit-report.md` (concise executive summary, attack surfaces covered, confirmed vulnerabilities ordered by severity, and actionable remediation steps)
- Every reported finding MUST cite an exact file path + line/symbol verified in source code or live response evidence from `{{SEC_CONTEXT_FILE}}`. Drop any unverified speculation cleanly instead of padding findings.
- Run BOTH official Cloudflare validator scripts before finishing:
  - `node S:/JOB/PACX/PACX/.claude/skills/security-audit/validate-coverage-ledger.cjs "{{SEC_OUT_DIR}}/coverage-ledger.json"`
  - `node S:/JOB/PACX/PACX/.claude/skills/security-audit/validate-findings.cjs "{{SEC_OUT_DIR}}/findings.json"`
- Only after both validators exit 0, write `DONE` to `{{STATUS_FILE}}`.
