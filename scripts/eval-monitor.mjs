import { tsImport } from 'tsx/esm/api'
globalThis.fetch = async () => { throw Error('offline_only') }
const { evaluate } = await tsImport('../evals/agentic/monitor/run.ts', import.meta.url)
const report = evaluate(); console.log(JSON.stringify(report, null, 2)); if (report.passed !== report.total) process.exitCode = 1
