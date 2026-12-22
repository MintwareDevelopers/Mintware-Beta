import {describe,it,expect} from 'vitest'
import {options,quoteSeed,STOCKS} from './stock-testnet.mjs'
describe('stock install inputs and integer seed valuation',()=>{
  it('uses the same command for every faucet ticker',()=>{
    for(const ticker of Object.keys(STOCKS)) {
      const o=options(['install',ticker,'--price','400.125'])
      expect(o.stock).toBe(STOCKS[ticker]); expect(o.answer).toBe(40012500000n)
      expect(o.stockSeed).toBe(5n*10n**18n); expect(o.broadcast).toBe(false)
    }
  })
  it('accepts an external feed without a synthetic price',()=>{
    expect(options(['install','TSLA','--feed',STOCKS.AMZN]).feed).toBe(STOCKS.AMZN)
    expect(()=>options(['install','TSLA','--feed',STOCKS.AMZN,'--price','400'])).toThrow()
  })
  it.each([
    ['install','TSLA','--feed',STOCKS.AMZN,'--price'],['install','TSLA','--price','--broadcast'],
    ['install','MSFT','--price','400'],['install','TSLA'],['install','TSLA','--price','0'],
    ['install','TSLA','--price','1e3'],['install','TSLA','--price','1.000000001'],
    ['install','TSLA','--price','1','--stock-seed','5.000000000000000001'],
    ['install','TSLA','--price','1','--broadcast','--broadcast'],
    ['install','TSLA','--price','1','--private-key','ignored'],
    ['push-price',STOCKS.TSLA,'--price','400','--stock-seed','1'],
  ])('rejects malformed or conflicting input %j',(...args)=>expect(()=>options(args)).toThrow())
  it('push-price is explicitly test-feed-only and unsigned by default',()=>{
    expect(options(['push-price',STOCKS.TSLA,'--price','401'])).toMatchObject({action:'push-price',answer:40100000000n,broadcast:false})
  })
  it('ceil-matches quote seed for every supported decimal scale without Number rounding',()=>{
    for(let d=0;d<=18;d++) for(let n=1n;n<100n;n++) {
      const stock=n*12345678901234567n,price=n*98765432109876543n,denom=10n**BigInt(36-d)
      const q=quoteSeed(stock,price,d)
      expect(q*denom>=stock*price).toBe(true)
      expect((q-1n)*denom<stock*price).toBe(true)
    }
    expect(quoteSeed(5n*10n**18n,400n*10n**18n,6)).toBe(2000000000n)
  })
})
