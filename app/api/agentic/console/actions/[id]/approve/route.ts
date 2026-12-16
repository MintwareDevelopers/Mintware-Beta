import { actionRoute } from '@/lib/agentic/console/action-route'
export const runtime = 'nodejs'
export const maxDuration = 60
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return actionRoute(request, context, 'approve')
}
