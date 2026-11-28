// Extracts public business information from one HTML page. Only what is on
// the page is returned: nothing is guessed (no constructed emails), and social
// links are recorded as links only (social pages are never fetched).
import { parse, type HTMLElement } from "node-html-parser";
import { normalizeEmail, normalizePhone, normalizePostcode, normalizeUrl } from "@/lib/leads/normalize";
import { findServices } from "@/lib/leads/services-vocab";
import { platformForUrl } from "./booking-platforms";

export interface Found {
  value: string;
  method: string;
}

export interface PageExtract {
  name: Found | null;
  emails: Found[];
  phones: Found[];
  addressLine: Found | null;
  postcode: Found | null;
  city: Found | null;
  services: string[];
  booking: { platform: string; url: string } | null;
  socialLinks: string[];
  contactPageUrl: string | null;
  servicesPageUrl: string | null;
  companyNumber: Found | null;
  legalName: Found | null;
}

const PLACEHOLDER_EMAIL = /^(you|your|name|email|user|someone|test)@|@(domain|yourdomain|email)\.|@sentry|wixpress\.com$|\.(png|jpe?g|gif|svg|webp)$/i;
const SOCIAL_HOSTS = /(^|\.)(instagram\.com|facebook\.com|tiktok\.com|youtube\.com|pinterest\.[a-z.]+|x\.com|twitter\.com)$/i;
const SOCIAL_SHARE = /\/(sharer|share|intent|dialog)\b/i;
const UK_PHONE_TEXT = /(?:\+44\s?\(?0?\)?[\s-]?|\(?0)\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}/g;
const POSTCODE_RE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/;
const COMPANY_NO_RE =
  /(?:company|registered|registration|reg\.?)\s*(?:no\.?|number|num\.?)?\s*(?:in england(?: (?:and|&) wales)?|in scotland|in northern ireland)?\s*(?:no\.?|number)?\s*[:#]?\s*((?:SC|NI|OC|SO|NC)?\d{6,8})\b/i;
const LEGAL_NAME_RE = /\b([A-Z][A-Za-z0-9&'’.\- ]{1,60}?\s(?:Ltd|Limited|LLP|PLC|Plc))\b\.?/;

function absolute(href: string | undefined, base: string): string | null {
  if (!href) return null;
  try {
    return normalizeUrl(new URL(href.trim(), base).toString());
  } catch {
    return null;
  }
}

function sameSite(a: string, b: string) {
  try {
    const ha = new URL(a).hostname.replace(/^www\./, "");
    const hb = new URL(b).hostname.replace(/^www\./, "");
    return ha === hb;
  } catch {
    return false;
  }
}

function pushUnique(list: Found[], v: Found) {
  if (!list.some((x) => x.value === v.value)) list.push(v);
}

/** Normalises a UK company number to 8 characters (e.g. 1234567 → 01234567). */
export function normalizeCompanyNumber(raw: string): string | null {
  const v = raw.toUpperCase().replace(/\s+/g, "");
  if (/^\d{6,8}$/.test(v)) return v.padStart(8, "0");
  if (/^(SC|NI|OC|SO|NC)\d{6}$/.test(v)) return v;
  return null;
}

interface JsonLdBusiness {
  name?: string;
  email?: string;
  telephone?: string;
  address?: { streetAddress?: string; addressLocality?: string; postalCode?: string } | string;
  sameAs?: string | string[];
  legalName?: string;
}

const BUSINESS_TYPES = /(LocalBusiness|HairSalon|BeautySalon|NailSalon|HealthAndBeautyBusiness|DaySpa|Organization|Store)/;

function jsonLdBusinesses(root: HTMLElement): JsonLdBusiness[] {
  const out: JsonLdBusiness[] = [];
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    let data: unknown;
    try {
      data = JSON.parse(s.textContent);
    } catch {
      continue;
    }
    const queue: unknown[] = Array.isArray(data) ? [...data] : [data];
    while (queue.length) {
      const item = queue.shift();
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (Array.isArray(obj["@graph"])) queue.push(...(obj["@graph"] as unknown[]));
      const type = ([] as unknown[]).concat(obj["@type"] ?? []).join(" ");
      if (BUSINESS_TYPES.test(type)) out.push(obj as JsonLdBusiness);
    }
  }
  return out;
}

export function extractPage(html: string, pageUrl: string): PageExtract {
  const root = parse(html, { blockTextElements: { script: true, style: true, noscript: false, pre: true } });
  const result: PageExtract = {
    name: null,
    emails: [],
    phones: [],
    addressLine: null,
    postcode: null,
    city: null,
    services: [],
    booking: null,
    socialLinks: [],
    contactPageUrl: null,
    servicesPageUrl: null,
    companyNumber: null,
    legalName: null,
  };

  // 1. Structured data (most reliable).
  for (const b of jsonLdBusinesses(root)) {
    if (b.name && !result.name) result.name = { value: String(b.name).trim(), method: "json-ld" };
    const e = b.email ? normalizeEmail(String(b.email).replace(/^mailto:/i, "")) : null;
    if (e && !PLACEHOLDER_EMAIL.test(e)) pushUnique(result.emails, { value: e, method: "json-ld" });
    const p = b.telephone ? normalizePhone(String(b.telephone)) : null;
    if (p) pushUnique(result.phones, { value: p, method: "json-ld" });
    if (b.address && typeof b.address === "object") {
      if (b.address.streetAddress && !result.addressLine) result.addressLine = { value: b.address.streetAddress.trim(), method: "json-ld" };
      if (b.address.addressLocality && !result.city) result.city = { value: b.address.addressLocality.trim(), method: "json-ld" };
      const pc = normalizePostcode(b.address.postalCode);
      if (pc && !result.postcode) result.postcode = { value: pc, method: "json-ld" };
    }
    if (b.legalName && !result.legalName) result.legalName = { value: b.legalName.trim(), method: "json-ld" };
    for (const s of ([] as string[]).concat(b.sameAs ?? [])) {
      const u = absolute(s, pageUrl);
      if (u && SOCIAL_HOSTS.test(new URL(u).hostname) && !result.socialLinks.includes(u)) result.socialLinks.push(u);
    }
  }

  // 2. Links: mailto, tel, booking platforms, social, contact and services pages.
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") ?? "";
    const text = a.textContent.trim().toLowerCase();
    if (/^mailto:/i.test(href)) {
      const e = normalizeEmail(decodeURIComponent(href.replace(/^mailto:/i, "").split("?")[0]));
      if (e && !PLACEHOLDER_EMAIL.test(e)) pushUnique(result.emails, { value: e, method: "mailto" });
      continue;
    }
    if (/^tel:/i.test(href)) {
      const p = normalizePhone(decodeURIComponent(href.replace(/^tel:/i, "")));
      if (p) pushUnique(result.phones, { value: p, method: "tel-link" });
      continue;
    }
    const url = absolute(href, pageUrl);
    if (!url) continue;
    const platform = platformForUrl(url);
    if (platform && !result.booking) {
      result.booking = { platform: platform.name, url };
      continue;
    }
    const host = new URL(url).hostname;
    if (SOCIAL_HOSTS.test(host) && !SOCIAL_SHARE.test(url) && !result.socialLinks.includes(url)) {
      result.socialLinks.push(url);
      continue;
    }
    if (sameSite(url, pageUrl)) {
      const path = new URL(url).pathname.toLowerCase();
      if (!result.contactPageUrl && (/contact|find-us|visit-us|get-in-touch/.test(path) || /^contact/.test(text))) result.contactPageUrl = url;
      else if (!result.servicesPageUrl && (/services|prices|price-list|treatments|menu/.test(path) || /^(services|prices|treatments)/.test(text))) {
        result.servicesPageUrl = url;
      }
    }
  }
  // Booking widgets embedded as scripts or iframes.
  if (!result.booking) {
    for (const el of root.querySelectorAll("script[src], iframe[src]")) {
      const url = absolute(el.getAttribute("src"), pageUrl);
      const platform = url ? platformForUrl(url) : null;
      if (platform && url) {
        result.booking = { platform: platform.name, url };
        break;
      }
    }
  }

  // 3. Visible text: emails, phones, postcode, address, services, company number.
  const text = root.querySelector("body")?.structuredText ?? root.structuredText;
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    const e = normalizeEmail(m[0]);
    if (e && !PLACEHOLDER_EMAIL.test(e)) pushUnique(result.emails, { value: e, method: "text" });
  }
  for (const m of text.matchAll(UK_PHONE_TEXT)) {
    const p = normalizePhone(m[0]);
    if (p && p.length >= 12 && p.length <= 13) pushUnique(result.phones, { value: p, method: "text" });
  }
  const addressEl = root.querySelector("address");
  if (addressEl && !result.addressLine) {
    const lines = addressEl.structuredText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines[0]) result.addressLine = { value: lines[0].replace(/,$/, ""), method: "address-element" };
  }
  if (!result.postcode) {
    const m = POSTCODE_RE.exec((addressEl?.structuredText ?? text).toUpperCase());
    const pc = m ? normalizePostcode(`${m[1]} ${m[2]}`) : null;
    if (pc) result.postcode = { value: pc, method: addressEl ? "address-element" : "text" };
  }
  result.services = findServices(text);
  const cn = COMPANY_NO_RE.exec(text);
  const number = cn ? normalizeCompanyNumber(cn[1]) : null;
  if (number) result.companyNumber = { value: number, method: "text" };
  if (!result.legalName) {
    const ln = LEGAL_NAME_RE.exec(text);
    if (ln) result.legalName = { value: ln[1].trim(), method: "text" };
  }

  // 4. Name fallbacks.
  if (!result.name) {
    const og = root.querySelector('meta[property="og:site_name"]')?.getAttribute("content");
    if (og?.trim()) result.name = { value: og.trim(), method: "og:site_name" };
  }
  if (!result.name) {
    const title = root.querySelector("title")?.textContent.split(/\s[|–—-]\s/)[0]?.trim();
    if (title) result.name = { value: title, method: "title" };
  }

  result.phones = result.phones.slice(0, 3);
  result.emails = result.emails.slice(0, 5);
  result.socialLinks = result.socialLinks.slice(0, 6);
  return result;
}
