import { spawn } from 'node:child_process'
export const consoleUrl = 'http://127.0.0.1:3010/app/agentic/console'
/** Only opens the loopback console after its guarded page returns 200. */
export async function openConsole(signal?: AbortSignal) {
  for (let attempt = 0; attempt < 120 && !signal?.aborted; attempt++) {
    const ready = await fetch(consoleUrl, { redirect: 'error', signal: AbortSignal.timeout(2000) }).then(r => r.status === 200, () => false)
    if (ready) {
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? null : 'xdg-open'
      if (!command) { console.log(`Open ${consoleUrl}`); return }
      const child = spawn(command, [consoleUrl], { stdio: 'ignore' })
      child.on('error', () => console.log(`Browser unavailable; open ${consoleUrl}`))
      child.on('exit', code => { if (code) console.log(`Browser unavailable; open ${consoleUrl}`) })
      return
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (!signal?.aborted) console.error(`Console did not become ready; open ${consoleUrl} after resolving launcher errors.`)
}
