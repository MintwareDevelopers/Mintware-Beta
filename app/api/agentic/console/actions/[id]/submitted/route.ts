import { actionRoute } from '@/lib/agentic/console/action-route'
export const runtime = 'nodejs'
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return actionRoute(request, context, 'submitted')
}
