// What one line of the list looks like. The site reads the list with this same file.
export const HEAD = ['id', 'product', 'answer', 'replacement', 'you lose', 'you keep'].join('\t');
export const ID = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,79}$/u;
export const clean = (s, max = 160) =>
  String(s ?? '')
    .replace(/_No response_/g, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .replace(/[<>|`]/g, '')
    .trim()
    .replace(/\.$/, '')
    .slice(0, max);
export const parse = (text) =>
  text
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .map((l) => l.replace(/\r$/, '').split('\t'));
export function wrong(r) {
  if (r.length !== 6) return `has ${r.length} columns, not 6`;
  const [id, , answer, best, lose, keep] = r;
  if (!ID.test(id)) return 'has no usable id';
  if (!['yes', 'part', 'no'].includes(answer)) return `answers "${answer}": use yes, part or no`;
  if (answer === 'no' ? best !== '-' : !ID.test(best)) return answer === 'no' ? 'says no, so the replacement must be -' : 'needs the id of a replacement';
  if (answer !== 'yes' && !lose) return 'needs "you lose": what would they miss?';
  if ([lose, keep].some((x) => x.length > 160 || x !== clean(x, 999))) return 'has text that is too long or has markup in it';
  return '';
}

// The other file people fill: software the site does not have yet (missing.tsv).
export const NEW = ['name', 'address', 'kind', 'what it does', 'stands in for'].join('\t');
export function odd(r) {
  if (r.length !== 5) return `has ${r.length} columns, not 5`;
  const [name, address, kind, does, instead] = r;
  if (!name || name.length > 80) return 'needs a name of at most 80 letters';
  if (!/^https?:\/\/([\w-]+\.)+[a-z][\w-]+([/?#]\S*)?$/i.test(address) || address.length > 200) return 'needs its own web address, starting with https://';
  if (!['open', 'paid'].includes(kind)) return `says "${kind}": use open or paid`;
  if (does.length < 8 || does.length > 160) return 'needs a line about what it does';
  if (kind === 'paid' && instead) return 'is paid, so it cannot stand in for something here';
  if ([name, does, instead].some((x) => x !== clean(x, 999) || x.length > 160)) return 'has text that is too long or has markup in it';
  return '';
}
