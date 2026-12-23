import { z } from 'zod'
import { TokenIdentitySchema } from '../domain'
export const Scope = z.object({ tenantId: z.string().uuid(), assetId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) }).strict()
const revision = z.number().int().nonnegative()
export const Command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z.object({ action: z.literal('start'), token: TokenIdentitySchema }).strict(),
  z.object({ action: z.literal('upload'), revision, name: z.string().trim().min(1).max(200),
    format: z.enum(['text', 'pdf']), purpose: z.enum(['dossier', 'nav', 'issuer_pack']),
    content: z.string().min(1).max(180000),
    // What the issuer says the token is. Only used for a dossier upload; a reviewer checks it before publishing.
    instrument: z.enum(['allocated_asset', 'fund_share', 'debt_claim', 'strategy_share', 'synthetic']).optional() }).strict(),
  z.object({ action: z.literal('answer'), revision, question: z.string().max(100), value: z.string().trim().min(1).max(4000) }).strict(),
  z.object({ action: z.literal('review'), revision, decision: z.enum(['approve', 'return']), note: z.string().trim().min(1).max(2000) }).strict(),
])
export type IssuerRecord = {
  tenantId: string; assetId: string; revision: number; token: z.infer<typeof TokenIdentitySchema>;
  status: 'documents' | 'review' | 'approved' | 'returned';
  documents: { id: string; name: string; purpose: string; contentHash: string }[];
  dossier?: import('../domain').AssetVersion;
  questions: { id: string; text: string; answer?: string }[];
  review?: { decision: string; note: string; reviewer: string };
}
