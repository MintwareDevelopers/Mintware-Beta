import { createServer } from 'node:net'
import EmbeddedPostgres from 'embedded-postgres'

/** Only infrastructure startup belongs here. Connections, migrations and assertions
 * deliberately remain outside this catch, so SQL regressions always fail. */
export async function startTestPostgres(directory: string) {
  const listener = createServer()
  let startupLog = ''
  try {
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', resolve)
    })
    const port = (listener.address() as { port: number }).port
    await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
    const server = new EmbeddedPostgres({ databaseDir: directory, user: 'postgres', password: 'postgres', port,
      persistent: false, initdbFlags: ['--locale=C', '--encoding=UTF8'], onLog: message => { startupLog = (startupLog + message).slice(-1500) } })
    await server.initialise()
    await server.start()
    return { server, port }
  } catch (error) {
    if (listener.listening) await new Promise<void>(resolve => listener.close(() => resolve()))
    // embedded-postgres rejects start only after its child has closed. Calling
    // stop then would wait for a second exit event forever. initialise has no server.
    const reason = `SKIP: embedded Postgres cannot start; real-Postgres tests not run: ${error instanceof Error ? error.message : startupLog || String(error)}`
    console.warn(reason)
    return { reason }
  }
}
