# T51 daily-run handoff

## Findings and changes

The committed appraisal policy, operations registry, ops policy and contract ABIs
already use static imports. The reachable application filesystem modules are
inventoried in `bundled-runtime.test.ts`. The cron's invocation scratch is already
created with `mkdtemp(join(os.tmpdir(), ...))`; hosted servicing uses journal
checkpoints. No additional tracing includes are needed for these imports, and
Next's existing memory settings and `vercel.json` are unchanged.

The offline bundle test removes source/config files from the deployment layout,
makes that deployment read-only, changes cwd, forbids network requests and rejects
application filesystem I/O outside absolute scratch paths. It exercises real
appraisal/ops cycles with injected snapshots, the supervisor, task store and hosted
scan checkpoints. Monitor RPC reads and servicing state reads are covered separately;
this is not a substitute for a deployed Next/Vercel invocation.

Fixed three concrete problems: scan failures were swallowed before classification;
NAV history read disposable scratch instead of the hosted journal; lock-file errors
other than EEXIST were incorrectly reported as lock contention. None is yet proven
to explain the initial production appraisal failure.

Hosted errors now use fixed classes, including `file_missing:<allowlisted basename>`
(or `file_missing:unknown`), `fs_readonly`, `fs_permission`, `fs_full`, `rpc_timeout`,
`rpc_unavailable`, `rpc_http_error`, `rpc_reverted`, `rpc_aborted`, `validation_error`,
`invalid_json`, `type_error`, known deadline/invariant labels and `unexpected_error`.
Causes are inspected without storing raw messages, paths, URLs, stacks or arbitrary
exception names. Appraisal/ops outcome errors and monitor read errors are also
classified before entering hosted evidence. The HTTP cron response remains the
existing summary allowlist.

Base out-of-band ops findings now carry an expiring, non-executable prepared
operator procedure with swap direction, numeric target/interval, snapshot block
and keeper limits. See [the operator runbook](base-band-remedy.md). This is not
sized/simulated calldata and must never be presented as authorization to sign.

## Verification on 2026-12-15 UTC

A local serverless run against free public RPC endpoints returned `ok` for monitor,
ops, appraisal and cardops; all three servicing scans returned `progress` with
`servicing_timeout`. No missing-file error was reproduced. No environment files,
secrets, paid model calls, remote migrations or transaction broadcasts were used.

The production cron was triggered at **00:53:01.897 UTC** with:

```sh
vercel crons run /api/cron/agentic-supervisor --project mintware-beta
```

The returned run ID was `5bbbd0b7-41fd-48af-98bb-45d43cb2123a`; its public
summary still showed Base/RWA escalations and zero prepared items.

That invocation uses the existing T50 production deployment
`dpl_6SUQxcToVwzGoGjRFrZAbQfoeQDa`, not this unpushed branch. It does **not** establish
T51 acceptance. The connected MCP account exposes a different, obsolete project;
the authenticated CLI has the correct `mintwarerepo-6701s-projects` scope.

The required typecheck, supervisor/appraisal/servicing/ops/monitor suites, and
`eval-supervisor`, `eval-ops`, `eval-appraisal` passed. Opt-in fork/DB tests were
skipped with RPC variables disabled; no remote test migrations were run.

## Required deployed acceptance

After the reviewed T51 commit is deployed through the normal release process,
verify its SHA before running the command above. Cron cadence is respected: a run
immediately after another run can return `not_due`, which is not acceptance. Wait
until the relevant skills are due; servicing progress retries at its retry cadence.
Do not erase the journal or checkpoints to force a run.

In the authenticated journal, inspect the returned run ID and every
`supervisor_skill` row: each due skill must be `ok` or `progress`, no `skill_failed`
or other error status, and no skipped required skills. Check that servicing
checkpoints advance across progress runs. Inspect the Base `pool_mark_deviation`
item for its numeric operator step and expiry. Retain the deployment SHA, run ID,
safe error classes, checkpoint cursors and prepared-step evidence in the ticket.
If an error remains, the new class identifies the next diagnostic path without
publishing its message. The original Vercel-only cause remains unconfirmed until
that deployed run is reviewed.
