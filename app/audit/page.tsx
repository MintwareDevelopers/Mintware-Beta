// /audit — PUBLIC "Security & audits" page. Deliberately generic: it lists the tools and review
// methods Mintware uses, not individual findings, counts, or open issues (those stay in
// docs/developers/audits/). Only list a tool here if it actually runs — in .github/workflows/
// (ci.yml, agentic-internal-audit.yml) or in the recorded audit rounds. Halmos is NOT listed as
// running: it is environment-blocked locally (see memory/halmos_env_blocker). Keep the
// "no external audit yet" statement until a real third-party audit report exists.

import type { ReactNode } from 'react'
import Link from 'next/link'
import { V2Nav } from '@/components/ui2/V2Nav'

type Tool = { name: string; what: string; when: string }

const LAYERS: { title: string; blurb: string; tools: Tool[] }[] = [
  {
    title: 'Smart contracts',
    blurb: 'The code that holds value gets the most checking.',
    tools: [
      { name: 'Foundry unit tests', what: 'Every contract entry point has tests for the expected path and for the ways it should refuse.', when: 'Every pull request' },
      { name: 'Fuzz testing', what: 'Foundry feeds thousands of random inputs into each function to find values that break its rules.', when: 'Every pull request' },
      { name: 'Stateful invariant testing', what: 'Long random sequences of deposits, withdrawals, swaps and admin calls, checking after each step that the accounting rules still hold.', when: 'Every pull request' },
      { name: 'Fork tests', what: 'Runs contracts against a copy of a live network with real pools and tokens instead of mocks.', when: 'Every pull request, where an RPC is available' },
      { name: 'Slither', what: 'A static analyser that flags known risky Solidity patterns. Each flag is reviewed and recorded with a decision.', when: 'Audit rounds' },
      { name: 'Aderyn', what: 'A second static analyser, used to catch patterns the first one misses.', when: 'Audit rounds' },
      { name: 'Coq proofs', what: 'Machine-checked proofs for the core rounding maths (mulDiv) that share and price calculations depend on.', when: 'Every pull request' },
    ],
  },
  {
    title: 'App and API',
    blurb: 'The web app and the server routes that talk to contracts and the database.',
    tools: [
      { name: 'TypeScript typecheck', what: 'Strict compile of the whole app. A type error blocks the merge.', when: 'Every pull request' },
      { name: 'Vitest', what: 'Unit and route tests, including proof-of-concept tests that recreate past findings to show they stay fixed.', when: 'Every pull request' },
      { name: 'Real-Postgres tests', what: 'Database functions are run against a real Postgres, including concurrent connections, to catch race conditions and double-counting.', when: 'Every pull request' },
      { name: 'Semgrep', what: 'Pattern rules that look for unsafe code in the agent tooling and its API routes. Runs offline, with no access to project secrets.', when: 'Internal audit workflow' },
    ],
  },
  {
    title: 'Off-chain services',
    blurb: 'The Rust services that make fast decisions outside the chain.',
    tools: [
      { name: 'cargo test', what: 'Unit tests for each service.', when: 'Every pull request' },
      { name: 'Clippy (warnings as errors)', what: 'The Rust linter, set so any warning fails the build.', when: 'Every pull request' },
    ],
  },
  {
    title: 'Secrets and dependencies',
    blurb: 'Things that can go wrong outside our own code.',
    tools: [
      { name: 'Gitleaks', what: 'Scans the repository and its history for keys or passwords committed by mistake.', when: 'Internal audit workflow' },
      { name: 'pnpm audit', what: 'Checks production packages against known vulnerability advisories.', when: 'Every pull request' },
      { name: 'Dependabot', what: 'Opens pull requests to update packages, so fixes are not missed.', when: 'Weekly' },
    ],
  },
]

const METHODS: { title: string; body: string }[] = [
  {
    title: 'Multi-round manual review',
    body: 'Each money-moving area has had several review rounds. Each round re-checks the fixes from the round before, because a fix can introduce a new problem.',
  },
  {
    title: 'Exploit replay',
    body: 'We take the kinds of attack that have hit other DeFi protocols (price manipulation, share inflation, reentrancy, frozen tokens) and try them against our own contracts on a real Uniswap v4 setup.',
  },
  {
    title: 'Adversarial verification',
    body: 'Every reported issue is challenged before it is accepted. One pass tries to prove it wrong, and a second pass writes and runs a test to check it.',
  },
  {
    title: 'Independent second review',
    body: 'A second, independent AI reviewer looks at the same code without seeing our conclusions, so its findings are not anchored to ours.',
  },
]

const LIFECYCLE = [
  ['Found', 'By a tool, a review round, or a test.'],
  ['Reproduced', 'A failing test shows the problem is real.'],
  ['Fixed', 'The code changes, and the test now passes.'],
  ['Kept', 'The test stays in the suite so the issue cannot come back unnoticed.'],
  ['Re-checked', 'Fuzz and invariant runs are repeated after every set of fixes.'],
] as const

function Kicker({ no, children }: { no: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 mb-4">
      <span className="font-mono font-semibold text-[12.5px] text-peri-deep tracking-[0.04em] pt-[0.3em]">{no}</span>
      <h2 className="font-semibold text-[clamp(1.4rem,3.2vw,1.85rem)] leading-[1.12] tracking-[-0.02em]">{children}</h2>
    </div>
  )
}

export default function AuditPage() {
  return (
    <div className="min-h-screen font-geist bg-[#F6F8FF] text-ink">
      <V2Nav />
      <main className="mx-auto max-w-[820px] px-6 max-[700px]:px-4 py-[44px]">

        <div className="text-[13px] font-semibold text-peri-deep">Security &amp; audits</div>
        <h1 className="text-[clamp(44px,5.6vw,76px)] leading-[.98] mt-4 text-balance">
          How we check our code.
        </h1>
        <p className="text-ink-mid text-[clamp(1.02rem,2.2vw,1.28rem)] leading-[1.5] max-w-[60ch] mt-5">
          Every change goes through automated tests, analysers and review before it merges.
          <span className="text-ink font-medium"> This page lists the tools and methods we use.</span>
        </p>

        <div className="grid grid-cols-3 max-[640px]:grid-cols-1 gap-3 mt-6">
          <Fact k="Checks run" v="On every pull request" />
          <Fact k="Covers" v="Contracts · app · services" />
          <Fact k="External audit" v="Not yet done" />
        </div>

        <div className="rounded-[16px] border border-hair p-4 mt-5 text-[13.5px] text-ink-mid leading-[1.55]"
          style={{ background: 'linear-gradient(120deg, rgba(39, 70, 255,0.08), var(--color-ground-cool, #F4F6F9))' }}>
          <span className="inline-block text-[13px] text-peri-deep border border-[rgba(39, 70, 255,0.3)] rounded-md px-1.5 py-0.5 mr-2 bg-white align-[2px]">Read first</span>
          This is a <b className="text-ink">self-audit</b>. No outside security firm has audited the contracts yet, and they run on
          <b className="text-ink"> testnet only</b>. Testing reduces risk; it cannot prove code is free of bugs. An external audit is
          required before real value is supported.
        </div>

        {LAYERS.map((layer, i) => (
          <section key={layer.title} className="mt-12">
            <Kicker no={String(i + 1).padStart(2, '0')}>{layer.title}</Kicker>
            <p className="text-ink-mid text-[15px] mt-[-6px] mb-5 max-w-[64ch]">{layer.blurb}</p>
            <div className="grid grid-cols-2 max-[600px]:grid-cols-1 gap-3">
              {layer.tools.map((t) => (
                <div key={t.name} className="soft-card p-5 max-[560px]:p-4">
                  <div className="font-mono font-semibold text-[13.5px] text-ink tracking-[-0.01em]">{t.name}</div>
                  <div className="text-[12.5px] text-peri-deep mt-0.5">{t.when}</div>
                  <p className="text-[13.5px] text-ink-mid leading-[1.5] mt-2.5">{t.what}</p>
                </div>
              ))}
            </div>
          </section>
        ))}

        <section className="mt-12">
          <Kicker no={String(LAYERS.length + 1).padStart(2, '0')}>How we review</Kicker>
          <p className="text-ink-mid text-[15px] mt-[-6px] mb-5 max-w-[64ch]">Tools catch known patterns. These methods look for the rest.</p>
          <div className="flex flex-col gap-3">
            {METHODS.map((m) => (
              <div key={m.title} className="soft-card p-5 max-[560px]:p-4 border-l-[4px]" style={{ borderLeftColor: 'var(--color-peri, #2746FF)' }}>
                <h3 className="font-semibold text-[15.5px] tracking-[-0.01em] mb-2">{m.title}</h3>
                <p className="text-[14px] text-ink-mid leading-[1.55]">{m.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-12">
          <Kicker no={String(LAYERS.length + 2).padStart(2, '0')}>What happens to an issue</Kicker>
          <ol className="list-none p-0 m-0 grid grid-cols-5 max-[700px]:grid-cols-1 gap-3">
            {LIFECYCLE.map(([step, body], i) => (
              <li key={step} className="rounded-[16px] border border-hair bg-white shadow-card p-4">
                <span className="font-bold text-[13px] text-white w-[26px] h-[26px] rounded-[8px] grid place-items-center"
                  style={{ background: 'linear-gradient(135deg,var(--color-peri-mid),var(--color-peri))' }}>{i + 1}</span>
                <div className="font-semibold text-[15px] mt-3">{step}</div>
                <p className="text-[13px] text-ink-mid leading-[1.5] mt-1">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <div className="mt-14 pt-6 border-t border-hair text-[13px] text-ink-soft leading-[1.6]">
          <p>
            <b className="text-ink-mid">This page describes our process, not a guarantee.</b> Smart contracts can contain bugs that
            testing does not find. Read the risks before using anything on the platform.
          </p>
          <p className="font-mono text-[11px] text-ink-soft mt-3">
            Mintware · Security &amp; audits ·{' '}
            <Link href="/risk-disclosures" className="text-peri-deep no-underline hover:underline">Risks →</Link>{' '}
            <Link href="/proof" className="text-peri-deep no-underline hover:underline ml-2">Proof on the network →</Link>
          </p>
        </div>

      </main>
    </div>
  )
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="rounded-[16px] border border-hair bg-white shadow-card p-4">
      <div className="text-[13px] font-semibold text-ink-soft">{k}</div>
      <div className="font-semibold text-[15px] mt-1">{v}</div>
    </div>
  )
}
