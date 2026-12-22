// Signs of deception that can be read off a message. Pure functions, no network.
const TWO_PART = /\.(co|com|org|net|ac|gov|edu|gv|or|ne|go)\.[a-z]{2}$/;
export function mainDomain(host) {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  // shortcut: a short pattern instead of the full public suffix list, enough until shared hosts matter.
  return parts.slice(TWO_PART.test('.' + parts.join('.')) ? -3 : -2).join('.');
}
export const domainOf = (address) => address.split('@').pop().toLowerCase();

export function safeLink(href) {
  try {
    if (/[\\\u0000-\u001f]/.test(href) || href.length > 65536) return null;
    const u = new URL(href);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(u.protocol) ? u : null;
  } catch {
    return null;
  }
}
const unwrap = (u) => {
  if (/(^|\.)safelinks\.protection\.outlook\.com$/.test(u.hostname)) return safeLink(u.searchParams.get('url') || '') || u;
  return u;
};
// The text names one address, the link leads to another.
export function linkLies(text, href) {
  const u = safeLink(href);
  if (!u || !/^http/.test(u.protocol)) return false;
  const shown = /^\s*(?:https?:\/\/)?((?:[a-z0-9äöüß-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#]\S*)?\s*$/i.exec(text)?.[1];
  if (!shown) return false;
  let host;
  try {
    host = new URL('https://' + shown).hostname;
  } catch {
    return false;
  }
  return mainDomain(host) !== mainDomain(unwrap(u).hostname);
}

export function senderWarnings(message, body = {}) {
  const out = [];
  const { name = '', address = '' } = message.from;
  const named = /[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}/i.exec(name)?.[0].toLowerCase();
  if (named && named !== address.toLowerCase()) out.push('Als Name steht dort ' + named + ', geschickt wurde die Nachricht aber von ' + address + '.');
  if (/(^|[.@])xn--/i.test(address)) out.push('Die Adresse des Absenders enthält Zeichen, die anderen Buchstaben zum Verwechseln ähnlich sehen können: ' + address);
  const reply = body.replyTo?.find((r) => r.address && mainDomain(domainOf(r.address)) !== mainDomain(domainOf(address)));
  if (reply) out.push('Eine Antwort ginge an eine andere Domain: ' + reply.address);
  // Only the topmost result was added by the own mail server, the ones below could be forged.
  const result = body.headers?.find(([k]) => k === 'authentication-results')?.[1] || '';
  if (/\bdmarc=fail/i.test(result) || (/\bspf=(fail|softfail)/i.test(result) && !/\bdkim=pass/i.test(result)))
    out.push('Der Mailserver konnte nicht bestätigen, dass die Nachricht wirklich von ' + domainOf(address) + ' kommt.');
  return out;
}
const DANGER = /\.(exe|msi|msix|bat|cmd|com|scr|pif|ps1|psm1|vbs?|vbe|jse?|wsf|wsh|hta|lnk|url|reg|jar|app|dmg|pkg|iso|img|vhdx?|apk|deb|rpm|sh|command|cpl|inf|chm|appref-ms|application|gadget|scf|sct|library-ms|settingcontent-ms|xll|one)$/i;
const CAREFUL = /\.(docm?|xlsm?|xlsb|xlam|pptm?|dotm|xltm|potm|ppsm|rtf|html?|xhtml|svg|xml|zip|7z|rar|gz|tgz|md|p12|pfx|key|pem)$/i;
export function fileRisk(name) {
  const clean = name.replace(/[\s.]+$/, '');
  return DANGER.test(clean) ? 'danger' : CAREFUL.test(clean) ? 'careful' : '';
}
