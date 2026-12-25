// The words of a text with markup, and whether anything but words would be lost with it. Pure functions on foreign HTML, nothing is ever shown from here.
const SIGNS = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', euro: '€', ndash: '–', mdash: '—', hellip: '…', bdquo: '„', ldquo: '“', rdquo: '”', sbquo: '‚', lsquo: '‘', rsquo: '’', middot: '·', bull: '•', amp: '&' };
const sign = (whole, name) => {
  if (name[0] !== '#') return SIGNS[name] ?? whole;
  const n = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '';
};
const inner = (html) => String(html || '').replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script|title|head)\b[\s\S]*?<\/\1\s*>/gi, '');
export function plain(html) {
  return inner(html)
    .replace(/[ \t]*\r?\n[ \t]*/g, ' ')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(td|th)\s*>/gi, '\t')
    // An empty paragraph is an empty line, a line break before its end is none.
    .replace(/<br\b[^>]*>\s*(?=<\/(p|div)\s*>)/gi, '')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr|ul|ol|blockquote|pre)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, sign)
    .replace(/[ \u00a0]+\n/g, '\n')
    .replace(/\n[ \u00a0]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
export const pictures = (html) => /<img\b/i.test(inner(html));
// Paragraphs and line breaks survive as plain text, everything else that is there to be seen does not.
export const styled = (html) => /<(b|strong|i|em|u|s|strike|del|ins|mark|h[1-6]|ul|ol|li|table|img|a|font|blockquote|pre|code|sub|sup|hr)\b/i.test(inner(html)) || /style\s*=\s*["'][^"']*(font-weight:\s*(bold|[6-9]00)|font-style:\s*italic|text-decoration[^;"']*(underline|line-through)|background)/i.test(inner(html));
export const escaped = (text) => String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const markup = (text) => '<html><body>' + escaped(text).replace(/\r?\n/g, '<br>') + '</body></html>';
