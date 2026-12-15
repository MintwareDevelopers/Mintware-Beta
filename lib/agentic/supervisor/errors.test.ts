import { expect, it } from 'vitest'
import { errorClass } from './errors'

it.each([
  [{code:'ENOENT',path:'/private/customer/appraisal-policy.json',message:'secret'}, 'file_missing:appraisal-policy.json'],
  [{code:'ENOENT',path:'/private/customer/secret-token.json'}, 'file_missing:unknown'],
  [{code:'EROFS'}, 'fs_readonly'], [{code:'EPERM'}, 'fs_permission'], [{code:'ENOSPC'}, 'fs_full'],
  [{cause:{code:'ETIMEDOUT'},message:'https://provider/key'}, 'rpc_timeout'],
  [{name:'HttpRequestError',cause:{code:'ECONNRESET'}}, 'rpc_unavailable'],
  [{name:'HttpRequestError'}, 'rpc_http_error'], [{name:'ContractFunctionRevertedError'}, 'rpc_reverted'],
  [{name:'ZodError',message:'secret'}, 'validation_error'], [new SyntaxError('secret'), 'invalid_json'],
  [new TypeError('secret'), 'type_error'], [new Error('servicing_timeout'), 'servicing_timeout'],
  [new Error('secret servicing_timeout'), 'unexpected_error'], ['secret', 'unexpected_error'],
])('classifies without publishing arbitrary fields: %#', (error, expected) => expect(errorClass(error)).toBe(expected))
it('handles cyclic causes without exposing stack or arbitrary names', () => {
  const error = {name:'secret',stack:'secret',cause:null as unknown}; error.cause=error
  expect(errorClass(error)).toBe('unexpected_error')
})
