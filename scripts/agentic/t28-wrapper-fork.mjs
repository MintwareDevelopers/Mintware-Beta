#!/usr/bin/env node
import { spawn } from 'node:child_process'
// T28.1: contract loss proof plus custody freeze -> critical supervisor inbox.
// No user endpoint, key, flag or broadcast passthrough. The test owns its loopback Anvil.
if (process.argv.length !== 2) throw Error('No arguments accepted; broadcasting is forbidden')
const child = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'lib/agentic/onboarding/wrapper.fork.test.ts', '--no-file-parallelism', '--reporter=verbose'], {
  stdio:'inherit', env:{...process.env, AGENTIC_WRAPPER_FORK:'true', BASE_SEPOLIA_RPC_URL:'https://base-sepolia-rpc.publicnode.com', BASE_RPC_URL:'https://base-rpc.publicnode.com'},
})
child.on('error', error => { console.error(error); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
