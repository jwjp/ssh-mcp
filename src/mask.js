// Replaces personal data and secrets in output before the agent sees it. It
// knows forms, not meanings: a name or an address has none to go by. Lengths
// are bounded so that a long line cannot make a pattern slow.

const cardNumber = text => {
  const digits = text.replace(/\D/gu, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits.at(-1 - i)) * (i % 2 ? 2 : 1);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
};

const RULES = [
  [/-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/gu, '[private key]'],
  [/\b(Bearer|Basic) +[A-Za-z0-9._~+/=-]{6,}/giu, '$1 [masked]'],
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/gu, '[masked]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu, '[masked]'],
  // The password in scheme://user:password@host.
  [/(:\/\/[^\s:/@]{0,100}:)[^\s/@]{1,200}@/gu, '$1[masked]@'],
  // key=value, key: value, and JSON, also JSON inside a JSON string.
  [/((?:password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|session_?id)\\?["']?\s{0,5}(?:=>|[:=])\s{0,5})(\\?["'])((?:(?!\2)[^\n]){1,2000})\2/giu, '$1$2[masked]$2'],
  [/((?:password|passwd|pwd|secret|token|api_?key|access_?key|private_?key|session_?id)\\?["']?\s{0,5}(?:=>|[:=])\s{0,5})(?!>|\[masked\])[^\s"'\\,;&]+/giu, '$1[masked]'],
  [/[A-Za-z0-9._%+-]{1,64}(?:@|%40)[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/gu, '[email]'],
  // Korean resident and foreigner registration numbers.
  [/(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])-?[1-8]\d{6}(?!\d)/gu, '[id number]'],
  [/(?<!\d)[2-6]\d{3}([ -]?)\d{4}\1\d{4}\1\d{4}(?!\d)/gu, text => cardNumber(text) ? '[card number]' : text],
  [/(?<!\d)(?:\+82[ -]?|0)1[016789][ .-]?\d{3,4}[ .-]?\d{4}(?!\d)/gu, '[phone]']
];

export function mask(text) {
  return RULES.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}
