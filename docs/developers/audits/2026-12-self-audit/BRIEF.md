# Mintware full-suite self-audit — December 2026 (brief for Codex)

You are auditing the Mintware repository at the commit this worktree is checked out on
(branch `audit/2026-12-self-audit`, cut from `origin/main`). You run once per **area**; the area
for this run is given at the end of your prompt. Audit that area thoroughly and to the standard
of a top-tier external security firm. Stay inside it except to follow a call or data flow
across a boundary.

## Read first

1. `.claude/STATE.md` — what is live, shelved and retired. Never report on shelved or archived code
   (`docs/archive/`, retired Arc/Lithic/LP Gateway paths) unless current code still calls it.
2. `CLAUDE.md` and the `.claude/rules/*.md` file for your area. Treat these as claims to check,
   not as facts.
3. Prior work for context, so you don't re-report it as new: `docs/developers/audits/`
   (round3, round4, closeout, open-gate register `2026-10-26-v1-open-gate-register.md`,
   audit-context dossiers). If a prior finding still reproduces, report it again with
   `"prior_ref"` set (for example `"R422"` or `"round4 V1-07"`).

## Hard rules

- **Do not modify existing source, tests, config or migrations.** You may only create new files in:
  - `docs/developers/audits/2026-12-self-audit/` (your report and scratch notes)
  - `contracts-v4/test/self-audit-2026-12/` (Forge proof-of-concept tests)
  - `lib/__self_audit_2026_12__/` (Vitest proof-of-concept tests)
  - `services/<name>/tests/self_audit_2026_12_*.rs` (Rust PoCs)
- **Never open, print, grep or copy `.env*` files, private keys, or secret values.** To check whether a
  secret is exposed, report the file path and line only, never the value. If you see one by
  accident, do not repeat it.
- No network access to production systems, no RPC broadcasts, no transactions, no paid APIs.
- Do not fix anything. Report.
- Evidence over opinion. Every finding needs `file:line` evidence. Prefer a PoC test that fails
  on current code. If you cannot reproduce it, say so and lower `confidence`.
- Running tests is encouraged: `forge test --match-path 'contracts-v4/test/self-audit-2026-12/*'`
  (export `PATH="$HOME/.foundry/bin:$PATH"`), `pnpm exec vitest run lib/__self_audit_2026_12__`,
  `cargo test` in a service dir. Fork tests needing an RPC will be skipped; that's fine.
- If a tool is missing or a test can't run, record that in the report's "Coverage limits". Don't
  claim coverage you didn't get.

## What to look for (apply what fits your area)

Access control and role/seat separation · initialization and upgrade/ownership paths ·
accounting and share math (rounding, inflation/donation, virtual offsets, first/last depositor) ·
price/oracle manipulation, stale marks, sequencer assumptions · reentrancy incl. read-only and
V4 unlock/callback ordering · token quirks (fee-on-transfer, pause/freeze/wipe, non-standard
ERC-4626) · DoS and griefing (gas, unbounded loops, stuck funds, blocked exits) · MEV/sandwich
on owner and keeper actions · idempotency, replay, race conditions, crash windows between a
transaction and its database write · signature domain/nonce/deadline/action binding · auth
bypass, missing rate limits, fail-open defaults · RLS, grants, `security_invoker` on views,
`SECURITY DEFINER` functions · secrets handling · SSRF, injection, unsafe deserialization,
CSP/XSS · dependency risk · claims in docs/UI that the code doesn't support.

## Severity

- **critical** — direct loss or theft of user funds, or full takeover, with a realistic path.
- **high** — loss of funds under plausible conditions, permanent freeze, or auth bypass.
- **medium** — bounded loss, temporary freeze, privileged-role abuse beyond documented trust,
  data exposure.
- **low** — defense in depth, edge cases with small impact.
- **info** — correctness, clarity, doc/code mismatch with no direct impact.

## Output (required)

Write two files, named by the area slug:

1. `docs/developers/audits/2026-12-self-audit/<area>.md` with sections:
   Scope (files and commit) · Method (what you ran, what you read) · Summary table ·
   Findings (each: ID, title, severity, confidence, evidence, impact, reproduction, suggested fix
   direction) · Checked and found sound (things you looked at hard and why they hold) ·
   Coverage limits.
2. `docs/developers/audits/2026-12-self-audit/<area>.findings.json` — a JSON array, one object per
   finding:

```json
{
  "id": "<AREA>-01",
  "title": "short claim",
  "severity": "critical|high|medium|low|info",
  "confidence": "confirmed|likely|possible",
  "files": ["path/to/file.sol:123"],
  "summary": "what is wrong",
  "impact": "what an attacker or failure achieves",
  "reproduction": "PoC path + command, or 'not reproduced: why'",
  "fix_direction": "one or two sentences",
  "prior_ref": null
}
```

An empty array is a valid result if you genuinely found nothing; say why in the markdown.
Your final message should be a five-line summary: counts by severity and the top three issues.
