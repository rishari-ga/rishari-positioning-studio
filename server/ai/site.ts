// Reads a client's own public website so the intake can draft a few starting answers (intake review, Dec 2026).
// Only the homepage and up to six key pages on the same site, text only, once per request.
// Every address, including each redirect, must resolve to a public internet address, so a client-supplied URL
// can never reach the app's own network.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import type { LookupFunction } from 'node:net';
import { config } from '../config.js';

export const MAX_KEY_PAGES = 6;
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const PAGE_TEXT_CHARS = 9_000;
const TOTAL_TEXT_CHARS = 45_000;
const USER_AGENT = 'RishariPositioningStudio/1.0 (reads a client-provided website to draft discovery answers)';

let allowPrivate = false;
// Tests serve pages from localhost. Refused in production, like the test AI provider.
export function allowPrivateHostsForTests(v: boolean) {
  if (config.isProd) throw new Error('Private hosts are never allowed in production.');
  allowPrivate = v;
}

export class SiteError extends Error {}

// ---- Address checks ---------------------------------------------------------------
const v4 = (ip: string) => ip.split('.').map(Number);
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = v4(ip);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;     // carrier-grade NAT
    if (a === 192 && b === 0) return false;                  // 192.0.0.0/24 and 192.0.2.0/24
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    return true;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    const mapped = low.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicAddress(mapped[1]);
    if (low === '::' || low === '::1') return false;
    if (/^f[cd]/.test(low) || /^fe[89ab]/.test(low) || /^ff/.test(low)) return false; // unique local, link local, multicast
    if (low.startsWith('64:ff9b:') || low.startsWith('2001:db8') || low.startsWith('100:')) return false;
    return true;
  }
  return false;
}

// DNS lookup that refuses private answers. Used for every connection, so a name can't switch to a private address
// between the check and the request.
const safeLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { all: true, family: (options as { family?: number }).family ?? 0 }, (err, addresses) => {
    if (err) return (callback as (e: Error) => void)(err);
    const list = addresses as dns.LookupAddress[];
    if (!list.length) return (callback as (e: Error) => void)(new SiteError('That address could not be found.'));
    if (!allowPrivate && list.some((a) => !isPublicAddress(a.address))) return (callback as (e: Error) => void)(new SiteError('That address is not a public website.'));
    if ((options as { all?: boolean }).all) return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    (callback as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family);
  });
};

// Accepts "example.com" too. Returns null when it isn't something we'll read.
export function normalizeSiteUrl(raw: string): URL | null {
  const t = raw.trim();
  if (!t) return null;
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (!allowPrivate && u.port && u.port !== '80' && u.port !== '443') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) { if (!allowPrivate && !isPublicAddress(host)) return null; }
  else if (!allowPrivate && (!host.includes('.') || /\.(local|internal|localhost|lan|home|corp)$/i.test(host) || host === 'localhost')) return null;
  u.hash = '';
  return u;
}

// ---- Fetching ---------------------------------------------------------------------
function getOnce(u: URL): Promise<{ status: number; location?: string; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: 'GET', lookup: safeLookup, timeout: TIMEOUT_MS,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml', 'Accept-Encoding': 'identity' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); resolve({ status, location: res.headers.location, type: '', body: '' }); return; }
      const type = String(res.headers['content-type'] ?? '');
      if (status >= 400) { res.resume(); resolve({ status, type, body: '' }); return; }
      if (type && !/html/i.test(type)) { res.resume(); resolve({ status, type, body: '' }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(new SiteError('That page is too large to read.')); return; } chunks.push(c); });
      res.on('end', () => resolve({ status, type, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new SiteError('The website took too long to respond.')));
    req.on('error', reject);
    req.end();
  });
}

export async function fetchPage(start: URL): Promise<{ url: string; html: string }> {
  let u = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await getOnce(u);
    if (r.status >= 300 && r.status < 400) {
      if (!r.location) throw new SiteError('The website sent us somewhere we could not follow.');
      const next = normalizeSiteUrl(new URL(r.location, u).toString());
      if (!next) throw new SiteError('The website redirected to an address we will not read.');
      u = next;
      continue;
    }
    if (r.status >= 400) throw new SiteError(`The website answered with an error (${r.status}).`);
    if (!r.body) throw new SiteError('That address did not return a web page.');
    return { url: u.toString(), html: r.body };
  }
  throw new SiteError('The website redirected too many times.');
}

// ---- Text and links ---------------------------------------------------------------
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…' };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
  return ENTITIES[e.toLowerCase()] ?? m;
});

export type PageText = { url: string; title: string; description: string; text: string; links: { href: string; label: string }[] };

export function extractPage(html: string, url: string): PageText {
  const title = decode((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim());
  const description = decode(html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1]
    ?? html.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1] ?? '').trim();
  const links: { href: string; label: string }[] = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    links.push({ href: decode(m[1]), label: decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() });
  }
  const text = decode(html
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|h[1-6]|br|tr|header|footer|nav|main)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\f\v\r]+/g, ' ').replace(/\n\s*/g, '\n').replace(/\n{2,}/g, '\n').trim();
  return { url, title, description, text: text.slice(0, PAGE_TEXT_CHARS), links };
}

const KEYWORDS: [RegExp, number][] = [
  [/about|our-story|who-we-are|company/, 5], [/service|what-we-do|offering|capabilit/, 5], [/product|solution|platform/, 4],
  [/pricing|plans|packages/, 4], [/how-it-works|approach|process|method/, 3], [/industr|who-we-serve|customers|clients|for-/, 3],
  [/feature/, 2], [/work|case|portfolio|results/, 2], [/team|founder|leadership/, 2],
];
const SKIP = /login|log-in|sign-?in|sign-?up|register|cart|checkout|account|privacy|terms|legal|cookie|careers|jobs|wp-admin|feed|\.(pdf|jpe?g|png|gif|svg|webp|zip|mp4|mp3|docx?|xlsx?)$/i;
const sameSite = (a: string, b: string) => a.replace(/^www\./, '') === b.replace(/^www\./, '');

// Picks the pages most likely to describe the business: about, services, products, pricing, and the like.
export function pickKeyPages(home: PageText, limit = MAX_KEY_PAGES): string[] {
  const base = new URL(home.url);
  const seen = new Set<string>([base.origin + base.pathname.replace(/\/$/, '')]);
  const scored: { url: string; score: number; order: number }[] = [];
  home.links.forEach((l, order) => {
    let u: URL;
    try { u = new URL(l.href, base); } catch { return; }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !sameSite(u.hostname, base.hostname)) return;
    u.hash = ''; u.search = '';
    const key = u.origin + u.pathname.replace(/\/$/, '');
    if (seen.has(key) || SKIP.test(u.pathname) || u.pathname === '/' ) return;
    seen.add(key);
    const hay = `${u.pathname} ${l.label}`.toLowerCase().replace(/\s+/g, '-');
    const score = KEYWORDS.reduce((n, [re, w]) => n + (re.test(hay) ? w : 0), 0) - (u.pathname.split('/').filter(Boolean).length > 2 ? 2 : 0);
    scored.push({ url: u.toString(), score, order });
  });
  const ranked = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.order - b.order);
  const picked = ranked.slice(0, limit).map((x) => x.url);
  // A site with unusual page names still gets a few of its first links read.
  if (picked.length < 3) for (const x of scored.filter((s) => s.score <= 0).slice(0, 3 - picked.length)) picked.push(x.url);
  return picked;
}

// Reads the homepage and key pages. Returns the text to draft from, and the addresses actually read.
export async function readSite(start: URL): Promise<{ pages: string[]; material: string }> {
  const homeRaw = await fetchPage(start);
  const home = extractPage(homeRaw.html, homeRaw.url);
  const others = await Promise.allSettled(pickKeyPages(home).map(async (u) => {
    const target = normalizeSiteUrl(u);
    if (!target) throw new SiteError('skipped');
    const r = await fetchPage(target);
    return extractPage(r.html, r.url);
  }));
  const pages = [home, ...others.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))];
  if (!pages.some((p) => p.text.length > 200)) throw new SiteError("We couldn't find enough readable text on that website.");
  let material = '';
  for (const p of pages) {
    const block = `Page: ${p.url}\nTitle: ${p.title}\n${p.description ? `Description: ${p.description}\n` : ''}Text:\n${p.text}\n\n`;
    if (material.length + block.length > TOTAL_TEXT_CHARS) { material += block.slice(0, Math.max(0, TOTAL_TEXT_CHARS - material.length)); break; }
    material += block;
  }
  return { pages: pages.map((p) => p.url), material };
}
