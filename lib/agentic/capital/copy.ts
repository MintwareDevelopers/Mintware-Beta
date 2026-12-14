export const copyAllowed = (text: string) =>
  !/\b(?:deposits?|savings|guaranteed|fixed\s+APY)\b/i.test(text.normalize('NFKC'))
