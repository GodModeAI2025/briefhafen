// Signs of deception that can be read off a message. Pure functions, no network.
// Characters nobody sees. Those that turn the writing direction make "Rechnungexe.pdf" out of "Rechnungfdp.exe".
export const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/[\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim();
// For comparing only, never for showing: without what nobody sees, and look-alikes such as the full-width @ in their plain form.
// The trade marks go too, they would turn into letters.
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2028\u2029\ufffc™℠]|(?![\t\n\f\r])\p{Cc}/gu;
// Signs of other scripts that look like a full stop. Next to a letter of their own script they are what they are.
const DOT = /(?<=[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\d-])[\u0660\u06f0\u0701\u0702\ua4f8\ua60e\u{10a50}\u{1d16d}](?=[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\d-])/gu;
export const bare = (s) => String(s || '').replace(UNSEEN, '').normalize('NFKC').replace(DOT, '.');
// Spaces so narrow that nobody sees them inside an address.
const NARROW = /[\u2000-\u200a\u202f\u205f]/g;
// The key of a picture in the text, percent-encoded or not.
export const cidOf = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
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
// Every web address in the text of a link counts, but in the middle of a sentence only what cannot be a file or an abbreviation.
// The limits keep a text made for it from freezing the tab.
const SHOWN = /(?<![\p{L}\p{N}@.-])(https?:\/\/)?((?:[\p{L}\p{N}-]{1,63}\.){1,10}\p{L}{2,63})(?::\d+)?\.?([/?#]\S*)?/giu;
// "1.会社概要" is a heading, "12.Mai" a date and "Dr.Meier" a person. What a dot belongs to can only be guessed, so these win.
const HEADING = /^(?:(?:\d{1,3}|[a-z])\.[^\0-\x7f][^.]*|\d{1,3}\.[a-z]{4,}|\d{1,2}\.(?:jan|feb|mär|mrz|apr|mai|jun|jul|aug|sep|okt|nov|dez)\p{L}*|(?:dr|prof|st|nr|hr|fr|kap|abs|art)\.\p{L}{4,})$/iu;
// Full-width, after a letter of its own script, it ends a sentence.
const STOP = /(?<=[^\0-\x7f！-～])[．﹒](?=[^\0-\x7f！-～])/gu;
const FILE = /\.(pdf|docx?|xlsx?|pptx?|odt|txt|csv|ics|eml|jpe?g|png|heic|json|js|html|css|php|xml)$/i;
// The same, but also the ends of real domains, so only when nothing follows.
const FILE_TOO = /\.(md|py|sh|zip)$/i;
// What stands behind "https://" or "www." claims to be an address, readable or not. Up to the first sign that no address has. What follows as path or query belongs to it, even when it holds another address.
const CLAIM = /(?:https?: ?[/\\\u2044\u2215\u29f8][/\\\u2044\u2215\u29f8 ]*|(?<![\p{L}\p{N}@.-])www\.)((?:[^\s/\\\u2044\u2215\u29f8?#()[\]<>"',;!|«»„“”‘’→。]|。(?=[a-z\d]))*)(?:[/?#]\S*)?/giu;
const line = (text) => bare(text).replace(/\s+/g, ' ').trim().slice(0, 5000);
// The text names one address, the link leads to another.
export function linkLies(text, href) {
  const u = safeLink(href);
  if (!u || !/^http/.test(u.protocol)) return false;
  const { hostname } = unwrap(u);
  // Of a number no part is a domain.
  const same = (host) => host === hostname || (!/^[\d.]+$/.test(host) && mainDomain(host) === mainDomain(hostname));
  const lies = (text) => {
    const words = line(text.replace(STOP, ' '));
    for (const [all, scheme, shown, rest] of words.matchAll(SHOWN)) {
      if (!scheme && !/^www\./i.test(shown) && (FILE.test(shown) || (!rest && (all !== words || FILE_TOO.test(shown) || HEADING.test(shown))))) continue;
      try {
        if (!same(new URL('https://' + shown).hostname)) return true;
      } catch {}
    }
    for (const [, claim] of line(text).matchAll(CLAIM)) {
      const host = claim.replace(/:\d*$/, '').replace(/[^\p{L}\p{N}]+$/u, '').toLowerCase();
      // The short name of a computer in the same network may be spelled out in the link.
      if (!host || (/^[a-z\d-]+$/.test(host) && hostname.startsWith(host + '.'))) continue;
      try {
        if (!same(new URL('https://' + host).hostname)) return true;
      } catch {
        return true;
      }
    }
    return false;
  };
  return lies(text) || lies(text.replace(NARROW, ''));
}

// The mail addresses that a name claims to be.
export const claimed = (name) =>
  (bare(name.replace(NARROW, '')).replace(/\s+/g, ' ').slice(0, 500).match(/[^\s@<>"()[\],;:]+@[^\s@<>"()[\],;:]+\.(?:\p{L}{2,}|xn--[a-z\d-]+)/giu) || []).map((a) => a.replace(/^'+/, '').toLowerCase());
// One spelling for each address, whichever way its domain is written.
const plain = (address) => {
  const [, name, host] = /^(.*@)?(.*)$/s.exec(bare(address).toLowerCase());
  try {
    return (name || '') + new URL('https://' + host).hostname;
  } catch {
    return (name || '') + host;
  }
};
// "xn--mller-kva" is müller. RFC 3492, the browser only knows the way there. null: it cannot be read.
function unpuny(label) {
  if (label.length > 63) return null;
  const out = [...label.slice(0, Math.max(label.lastIndexOf('-'), 0))];
  let n = 128;
  let i = 0;
  let bias = 72;
  for (let at = label.lastIndexOf('-') + 1; at < label.length; ) {
    const before = i;
    for (let k = 36, weight = 1; ; k += 36) {
      const c = label.charCodeAt(at++);
      const digit = c >= 97 && c <= 122 ? c - 97 : c >= 48 && c <= 57 ? c - 22 : NaN;
      if (Number.isNaN(digit)) return null;
      i += digit * weight;
      const least = Math.min(26, Math.max(1, k - bias));
      if (digit < least) break;
      weight *= 36 - least;
    }
    let delta = Math.floor((i - before) / (before ? 2 : 700));
    delta += Math.floor(delta / (out.length + 1));
    for (bias = 0; delta > 455; bias += 36) delta = Math.floor(delta / 35);
    bias += Math.floor((36 * delta) / (delta + 38));
    n += Math.floor(i / (out.length + 1));
    i %= out.length + 1;
    if (n > 0x10ffff) return null;
    out.splice(i++, 0, String.fromCodePoint(n));
  }
  return /[^\0-\x7f]/.test(out.join('')) ? out.join('') : null;
}
const spelled = (address) => address.toLowerCase().replace(/(?<=^|[.@])xn--([^.@]*)/g, (all, label) => unpuny(label) ?? '\ufffd');
export function senderWarnings(message, body = {}) {
  const out = [];
  const { name = '', address = '' } = message.from;
  const named = claimed(name).find((a) => plain(a) !== plain(address));
  if (named) out.push('Als Name steht dort ' + named + ', geschickt wurde die Nachricht aber von ' + address + '.');
  if (/[^\u0000-\u007fäöüß]/i.test(spelled(address))) out.push('Die Adresse des Absenders enthält Zeichen, die anderen Buchstaben zum Verwechseln ähnlich sehen können: ' + address);
  const reply = body.replyTo?.find((r) => r.address && mainDomain(domainOf(plain(r.address))) !== mainDomain(domainOf(plain(address))));
  if (reply) out.push('Eine Antwort ginge an eine andere Domain: ' + reply.address);
  // Only the topmost result was added by the own mail server, the ones below could be forged.
  const result = body.headers?.find(([k]) => k === 'authentication-results')?.[1] || '';
  if (/\bdmarc=fail/i.test(result) || (/\bspf=(fail|softfail)/i.test(result) && !/\bdkim=pass/i.test(result)))
    out.push('Der Mailserver konnte nicht bestätigen, dass die Nachricht wirklich von ' + domainOf(address) + ' kommt.');
  return out;
}
// What Outlook blocks and still turns up in mail, and what macOS runs or installs.
const DANGER = /\.(exe|msi|msix|msp|mst|msu|bat|cmd|com|scr|pif|ps[12]|ps[12]xml|psc1|psm1|vb|vbs?|vbe|jse?|ws|wsc|wsf|wsh|hta|lnk|url|website|reg|jar|jnlp|app|appx|dmg|m?pkg|iso|img|vhdx?|apk|deb|rpm|cab|diagcab|sh|csh|ksh|zsh|command|tool|terminal|cpl|inf|chm|hlp|msc|appref-ms|application|gadget|scf|sct|library-ms|search-ms|settingcontent-ms|xll|iqy|slk|mde|one|rdp|pyw?|pyzw?|pl|desktop|scptd?|applescript|action|workflow|inetloc|fileloc|webloc|mobileconfig|prefpane|kext)$/i;
const CAREFUL = /\.(docm?|xlsm?|xlsb|xlam|pptm?|dotm|xltm|potm|ppsm|rtf|s?html?|mhtml?|ehtml?|xht(?:ml?)?|svg|xml|zip|7z|rar|gz|tgz|md|p12|pfx|key|pem|crt|cer)$/i;
// Opened from a file this program shares its store with every other page opened from a file, in most browsers.
// And most of them run as a page what they do not know, Safari even a DOCX. Pages under these names stayed harmless in all three, measured.
// A name that is all ending has none for the system it is saved on, hence the character in front.
export const SAFE = /[^\s.\p{C}]\.(pdf|png|jpe?g|gif|webp|bmp|tiff?|txt|csv|ics|mp3|m4a|wav|mp4|mov)$/iu;
export function fileRisk(name) {
  const end = /^.*[^\s.]/s.exec(bare(name))?.[0] || '';
  return DANGER.test(end) ? 'danger' : CAREFUL.test(end) ? 'careful' : '';
}
