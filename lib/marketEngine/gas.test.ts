import { expect, it } from 'vitest'
import { engineWithdrawGas } from './gas'

it.each([
  [510_000n, 1_400_000n], // ordinary gas consumed is too low a transaction limit
  [1_260_000n, 1_400_000n], // observed guard threshold still needs a margin
  [1_400_000n, 1_400_000n],
  [6_000_000n, 6_000_000n], // expensive sources retain their larger estimate
])('withdrawal estimate %s uses gas limit %s', (estimate, expected) => {
  expect(engineWithdrawGas(estimate)).toBe(expected)
})
