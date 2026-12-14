// Conservative display shapes, not semantic verification. Unknown wording needs review.
export const shortPayout = (s: string) => /^[A-Z]{2,6}$/.test(s) || /^(?:(?:US |U\.S\. |United States )?dollars?|euros?|cash|(?:allocated |unallocated |physical )?gold|gold bars?|silver|ether|bitcoin|stablecoins?)$/i.test(s)
export const shortFrequency = (s: string) => /^(?:as of the end of each quarter|daily|weekly|monthly|quarterly|annually|annual|hourly|real[- ]time|24\/7|continuously|each business day|every business day|at the time of (?:purchase|redemption)|every (?:[1-9][0-9]* )?(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?))$/i.test(s)
export const methodPhrase = (s: string) => s.length <= 80 && /^(?:through|via|by|with|in|on|at|from|for)\s+[\p{L}\p{N} -]+$/iu.test(s)
  && !/\b(?:if|unless|when|which|that|who|and|or|includes?|requires?|acting|plus|less)\b/i.test(s)
