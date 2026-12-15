import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { WeeklyReport } from './weekly'
export async function weeklyProcess(args: string[], budget: number): Promise<WeeklyReport> {
  try {
    const {stdout} = await promisify(execFile)(process.execPath, args,
      {timeout: budget, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024})
    return JSON.parse(stdout) as WeeklyReport
  } catch (error) {
    if ((error as {killed?: boolean}).killed) throw Error('weekly_measures_timeout')
    throw error
  }
}
