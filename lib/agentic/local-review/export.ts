import { createFactRepository } from '../facts/repository'
import { reviewExport } from './data'
import { localScope } from './session'

/** Use the screen's authenticated, schema-parsed stored snapshot and document-staleness policy. */
export async function exportLocalReview() {
  const result = await createFactRepository().queue({ accessToken: '', wallet: '', requestHost: 'localhost:3010' }, localScope)
  return reviewExport(result)
}
