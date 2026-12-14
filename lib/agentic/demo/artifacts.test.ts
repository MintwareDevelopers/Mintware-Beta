import { expect, it } from 'vitest'
import { immutableNodes, immutableId } from './artifacts'
it('explains how to recover artifacts rebuilt without an AST', () => {
  expect(() => immutableNodes({}, 'MintwareMarketEngineCore')).toThrow('forge build --ast --force')
  expect(() => immutableNodes({ ast: { nodes: [] } }, 'MintwareMarketEngineCore')).toThrow(
    'Missing compiler AST'
  )
})
it('requires the actual immutable declaration before reading runtime offsets', () => {
  const nodes = immutableNodes(
    { ast: { nodes: [{ name: 'Core', nodes: [{ name: 'band', id: 42 }] }] } },
    'Core'
  )
  expect(immutableId(nodes, 'band')).toBe(42)
  expect(() => immutableId(nodes, 'missing')).toThrow('no immutable declaration for missing')
})
