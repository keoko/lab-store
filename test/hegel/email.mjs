// Commerce's check of a guest email (setGuestEmailOnCart, isEmailAvailable), probed on the
// sandbox; it behaves as Laminas' EmailAddress and Hostname validators. Commerce keeps the
// email as sent, without trimming or lower-casing. An email is local@host, split at the last
// `@`, where:
// - local is one or more dot-separated atoms of RFC 5322 atext or any non-ASCII character in
//   the Basic Multilingual Plane (an emoji is out), at most 64 UTF-8 bytes;
// - host is no IPv4 address, at most 254 bytes, and has two labels or more; the last, the TLD,
//   has at least two characters;
// - the host is lower-cased, ß mapped to ss, and an `xn--` label decoded from punycode (it
//   fails if it doesn't decode);
// - no label starts or ends with `-` or has `--` as its 3rd and 4th characters;
// - a label has 1 to 63 characters from [A-Za-z0-9-], plus `_` unless it is the second-level
//   label (or equal to it), or all from one script of the TLD's IDN table, if it has one.
// So `a@ex.c_m`, `a@x_y.ex.com`, `a@ex.12` and `ä@ex.com` are accepted; `a,b@ex.com`,
// `a@-ex.com`, ` a@b.co`, `a@ex.com.`, `a@ex_x.com` and `a@1.2.3.45` are rejected.
import { isIP } from 'node:net';
import { domainToASCII, domainToUnicode } from 'node:url';
import * as gs from '@hegeldev/hegel/generators';

// The IDN tables of TLDs probed, by TLD in punycode: a label fits one if all its characters
// are from one of its scripts, or [a-z0-9-] where the script allows ASCII letters. Commerce
// holds a table for many more TLDs, which the model doesn't, so IDN letters and punycode TLDs
// are only drawn from probed ones (other TLDs probed hold none).
const LATIN = /[a-z0-9-]|\p{Script=Latin}/u;
const HAN = /[a-z0-9-]|\p{Script=Han}/u;
const CYRILLIC = /[0-9-]|\p{Script=Cyrillic}/u;
const RUSSIAN = /[0-9-]|[а-яё]/u;
const IDN_TABLES = {
  com: [LATIN, HAN, CYRILLIC],
  net: [LATIN, HAN, CYRILLIC],
  de: [LATIN],
  at: [LATIN],
  org: [LATIN],
  'xn--p1ai': [RUSSIAN],
  'xn--fiqs8s': [HAN],
};
const PROBED_TLDS = [...Object.keys(IDN_TABLES), 'рф', 'co', 'cc', 'zz', '12', 'c_m', 'xn--j1amh',
  'xn--5tzm5g', 'xn--4caa', 'xn--a-'];

const ATOM = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~\u0080-\uFFFF-]+$/u;
const dashesFit = (label) => !label.startsWith('-') && !label.endsWith('-')
  && label.slice(2, 4) !== '--';
const labelFits = (label, { secondLevel, table = [] }) => {
  const name = /^xn--/.test(label) ? domainToUnicode(label) : label;
  if (!name || !dashesFit(name)) return false;
  if (/^[a-z0-9-]{1,63}$/.test(name)) return true;
  if (name !== secondLevel && /^[a-z0-9_-]{1,63}$/.test(name)) return true;
  return [...name].length <= 63
    && table.some((script) => [...name].every((char) => script.test(char)));
};

// Commerce counts "0" as missing, as PHP's empty() does.
const missing = (email) => email === '' || email === '0';

// The setGuestEmailOnCart error for `email`, or null.
export function emailError(email) {
  if (missing(email)) return 'Required parameter "email" is missing';
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const host = email.slice(at + 1);
  // Commerce lower-cases the host and maps ß to ss (UTS46) before checking it.
  const labels = host.toLowerCase().replaceAll('ß', 'ss').split('.');
  const tld = labels.at(-1);
  const table = IDN_TABLES[tld] ?? IDN_TABLES[domainToASCII(tld)];
  const context = { secondLevel: labels.at(-2), table };
  const valid = at > 0 && Buffer.byteLength(local) <= 64
    && local.split('.').every((atom) => ATOM.test(atom))
    && !isIP(host) && Buffer.byteLength(host) <= 254 && labels.length > 1
    && [...tld].length >= 2 && labels.every((label) => labelFits(label, context));
  return valid ? null : 'Invalid email format';
}

// The isEmailAvailable error for `email`, or null. The sandbox reports every valid email as
// available, its customers' included.
export const availabilityError = (email) => {
  if (missing(email)) return 'Email must be specified';
  return emailError(email) && 'Email is invalid';
};

// Emails near Commerce's rule: valid addresses (gs.emails, with an unprobed punycode TLD
// swapped for a probed one), random text, and addresses built from atoms and labels that may
// break it, by a character, a dash, an empty part, a length or surrounding space.
const validEmail = gs.composite((tc) => {
  const email = tc.draw(gs.emails(), 'valid email');
  const tld = email.slice(email.lastIndexOf('.') + 1);
  if (!/^xn--/i.test(tld) || PROBED_TLDS.includes(tld.toLowerCase())) return email;
  return `${email.slice(0, -tld.length)}${tc.draw(gs.sampledFrom(PROBED_TLDS), 'tld')}`;
});
const ATEXT = "aZ09!#$%&'*+/=?^_`{|}~-";
const atom = gs.oneOf(
  gs.text({ alphabet: ATEXT, minSize: 1, maxSize: 70 }),
  gs.text({ alphabet: `${ATEXT},"() @[]\\;:<>äÄß€😀`, maxSize: 6 }),
);
const builtEmail = gs.composite((tc) => {
  const local = tc.draw(gs.arrays(atom, { minSize: 1, maxSize: 3 }), 'local').join('.');
  const tld = tc.draw(gs.oneOf(
    gs.sampledFrom(PROBED_TLDS),
    gs.text({ alphabet: 'aZ09_-', maxSize: 70 }),
    gs.text({ maxSize: 4 }),
  ), 'tld');
  const idn = PROBED_TLDS.includes(tld.toLowerCase());
  const label = gs.oneOf(
    gs.text({ alphabet: 'aZ09-', minSize: 1, maxSize: 70 }),
    gs.text({ alphabet: `aZ09-_,! ${idn ? 'äÄßп中😀' : ''}`, maxSize: 6 }),
    ...(idn ? [gs.sampledFrom(['xn--4ca', 'XN--4CA', 'xn--zz', 'xn--a-', 'xn--bcher-kva'])] : []),
  );
  const labels = tc.draw(gs.arrays(label, { maxSize: 5 }), 'labels');
  const space = tc.draw(gs.sampledFrom(['', ' ']), 'space');
  return `${local}@${[...labels, tld].join('.')}${space}`;
});
// A dotted quad, valid or not.
const ipEmail = gs.arrays(gs.integers({ minValue: 0, maxValue: 300 }), { minSize: 4, maxSize: 4 })
  .map((parts) => `a@${parts.join('.')}`);
export const emailInput = gs.oneOf(validEmail, builtEmail, ipEmail, gs.text());
