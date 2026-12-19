/**
 * Name, address and phone (NAP) on a local business's own pages: does each page show the details the site
 * config says, does any page show a different phone number, and does the LocalBusiness markup agree.
 * Pure: the command fetches the pages; tests pass HTML.
 */
import { jsonLdNodes, text, typesOf, visibleText, type JsonLdNode } from '../lib/jsonld.js';
import type { LocalConfig } from '../sites/types.js';

export interface NapExpected {
  name: string;
  address: string;
  city: string;
  phone: string;
}

export type SchemaState = 'missing' | 'matches' | 'differs';

export interface NapPageFinding {
  url: string;
  /** HTTP status, or 0 when the page could not be fetched. */
  status: number;
  showsName: boolean;
  showsAddress: boolean;
  showsPhone: boolean;
  /** Phone numbers on the page that are not the business's number. */
  otherPhones: string[];
  schema: SchemaState;
  /** What the markup says differently ("telephone 0131 555 0199", "address 14 Harbour St"). */
  schemaDiffers: string[];
}

export const expectedFrom = (displayName: string, local: LocalConfig): NapExpected => ({
  name: local.name ?? displayName,
  address: local.address,
  city: local.city,
  phone: local.phone,
});

const digits = (s: string) => s.replace(/\D/g, '');
/** Two numbers are the same when their last 9 digits agree: country codes and trunk zeros differ by habit, not by line. */
export const samePhone = (a: string, b: string) => {
  const x = digits(a);
  const y = digits(b);
  if (x.length < 7 || y.length < 7) return false;
  const n = Math.min(9, x.length, y.length);
  return x.slice(-n) === y.slice(-n);
};

const ABBREV: Array<[RegExp, string]> = [
  [/\bst\b/g, 'street'],
  [/\brd\b/g, 'road'],
  [/\bave?\b/g, 'avenue'],
  [/\bblvd\b/g, 'boulevard'],
  [/\bdr\b/g, 'drive'],
  [/\bln\b/g, 'lane'],
  [/\bsq\b/g, 'square'],
  [/\bhwy\b/g, 'highway'],
  [/\bste\b/g, 'suite'],
  [/\bn\b/g, 'north'],
  [/\bs\b/g, 'south'],
  [/\be\b/g, 'east'],
  [/\bw\b/g, 'west'],
];
export function normAddress(s: string): string {
  let x = s.toLowerCase().replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const [re, to] of ABBREV) x = x.replace(re, to);
  return x;
}
/** The street line without the unit ("12 Harbour St, Suite 4" -> "12 harbour street"): units are often left off. */
export const streetLine = (address: string) => normAddress(address.split(/,|\b(?:suite|ste|unit|apt|floor)\b/i)[0] ?? address);

/** Phone-shaped strings: 7+ digits with the usual separators, plus every tel: link. */
export function phonesIn(html: string, pageText: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/href=["']tel:([^"']+)["']/gi)) found.add(decodeURIComponent(m[1]!).trim());
  for (const m of pageText.matchAll(/(?:\+?\d[\d\s().-]{6,18}\d)/g)) {
    const d = digits(m[0]);
    // Years, prices and order numbers are digits too: keep what has phone length and a separator or a plus.
    if (d.length >= 9 && d.length <= 15 && /[\s().+-]/.test(m[0])) found.add(m[0].trim());
  }
  return [...found];
}

const LOCAL_TYPES = /LocalBusiness|Store|Restaurant|Cafe|CafeOrCoffeeShop|Bakery|BarOrPub|Dentist|Physician|MedicalClinic|AutoRepair|HomeAndConstructionBusiness|ProfessionalService|LegalService|BeautySalon|HairSalon|HealthAndBeautyBusiness|FoodEstablishment|LodgingBusiness|Hotel|ExerciseGym|SportsActivityLocation/;
const isLocalNode = (n: JsonLdNode) => typesOf(n).some((t) => LOCAL_TYPES.test(t)) || (n.address != null && n.telephone != null);

function schemaState(nodes: JsonLdNode[], want: NapExpected): { schema: SchemaState; schemaDiffers: string[] } {
  const local = nodes.filter(isLocalNode);
  if (!local.length) return { schema: 'missing', schemaDiffers: [] };
  const differs: string[] = [];
  for (const n of local) {
    const tel = text(n.telephone);
    if (tel && !samePhone(tel, want.phone)) differs.push(`telephone ${tel}`);
    const addr = n.address && typeof n.address === 'object' ? (n.address as Record<string, unknown>) : null;
    const street = addr ? text(addr.streetAddress) : text(n.address);
    if (street && !normAddress(street).includes(streetLine(want.address))) differs.push(`address ${street}`);
  }
  return { schema: differs.length ? 'differs' : 'matches', schemaDiffers: [...new Set(differs)] };
}

export function checkNapPage(url: string, status: number, html: string, want: NapExpected): NapPageFinding {
  if (!html) return { url, status, showsName: false, showsAddress: false, showsPhone: false, otherPhones: [], schema: 'missing', schemaDiffers: [] };
  const pageText = visibleText(html);
  const phones = phonesIn(html, pageText);
  const own = phones.filter((p) => samePhone(p, want.phone));
  const other = phones.filter((p) => !samePhone(p, want.phone) && digits(p).length >= 10);
  return {
    url,
    status,
    showsName: pageText.toLowerCase().includes(want.name.toLowerCase()),
    showsAddress: normAddress(pageText).includes(streetLine(want.address)),
    showsPhone: own.length > 0,
    otherPhones: [...new Set(other)],
    ...schemaState(jsonLdNodes(html), want),
  };
}

/** Which pages to check: the config's list, else the home page and pages.json entries that sound like contact pages. */
export function napPageUrls(domain: string, local: LocalConfig, mapPages: string[]): string[] {
  const abs = (p: string) => (/^https?:\/\//.test(p) ? p : `https://${domain}${p.startsWith('/') ? '' : '/'}${p}`);
  if (local.napPages?.length) return [...new Set(local.napPages.map(abs))];
  const contact = mapPages.filter((u) => /contact|about|location|visit|find-us|store-locator|hours/i.test(u));
  return [...new Set([abs('/'), ...contact.map(abs)])].slice(0, 12);
}
