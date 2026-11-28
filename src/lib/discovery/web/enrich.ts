// Enriches one business from its own website: robots.txt first, then the
// homepage, then at most two more pages on the same site (contact, services).
// Every value found is stored with the page URL and the time it was read.
import { addField, type FieldMap } from "../types";
import type { FetchResult, WebFetcher } from "./fetcher";
import { extractPage, type PageExtract } from "./extract";
import { ALLOW_ALL, DISALLOW_ALL, policyFromText, type RobotsPolicy } from "./robots";

export const MAX_PAGES_PER_SITE = 3;
export const MIN_DELAY_MS = 2_000;
export const MAX_DELAY_MS = 10_000;

export type WebsiteEnrichmentStatus = "DONE" | "PARTIAL" | "FAILED" | "BLOCKED_BY_ROBOTS";

export interface WebsiteEnrichment {
  status: WebsiteEnrichmentStatus;
  /** true when a retry later could succeed (timeouts, 5xx, 429, network). */
  transient: boolean;
  error: string | null;
  pagesFetched: number;
  finalUrl: string | null;
  fields: FieldMap;
  name: string | null;
  emails: { value: string; sourceUrl: string }[];
  phones: { value: string; sourceUrl: string }[];
  addressLine: string | null;
  postcode: string | null;
  city: string | null;
  services: string[];
  bookingPlatform: string | null;
  bookingUrl: string | null;
  socialLinks: string[];
  contactPageUrl: string | null;
  companyNumber: string | null;
  legalName: string | null;
}

/** Caches robots.txt per origin for the life of the worker process. */
export class RobotsCache {
  private readonly cache = new Map<string, Promise<{ policy: RobotsPolicy; transient: boolean }>>();
  constructor(private readonly fetcher: WebFetcher) {}

  get(origin: string) {
    let p = this.cache.get(origin);
    if (!p) {
      p = this.load(origin);
      this.cache.set(origin, p);
    }
    return p;
  }

  private async load(origin: string): Promise<{ policy: RobotsPolicy; transient: boolean }> {
    const res = await this.fetcher.fetch(`${origin}/robots.txt`, "robots");
    if (res.ok) return { policy: policyFromText(res.body), transient: false };
    if (res.reason === "http_error" && res.status != null) {
      // 401/403: treated as "keep out" (stricter than RFC 9309). Other 4xx: no robots.txt → allowed.
      if (res.status === 401 || res.status === 403) return { policy: DISALLOW_ALL(`robots.txt returned ${res.status}`), transient: false };
      if (res.status < 500) return { policy: ALLOW_ALL, transient: false };
    }
    if (res.reason === "not_html") return { policy: ALLOW_ALL, transient: false }; // served as HTML: no usable robots.txt
    // Server errors, timeouts, network problems: assume complete disallow (RFC 9309) and retry later.
    this.cache.delete(origin);
    return { policy: DISALLOW_ALL(`robots.txt unavailable (${res.reason})`), transient: true };
  }
}

/** Keeps a minimum gap between requests to the same host. */
export class PoliteScheduler {
  private readonly next = new Map<string, number>();
  constructor(
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly now: () => number = () => Date.now(),
  ) {}

  async wait(host: string, delayMs: number) {
    const at = this.next.get(host) ?? 0;
    const t = this.now();
    if (at > t) await this.sleep(at - t);
    this.next.set(host, Math.max(at, t) + delayMs);
  }
}

export interface EnrichDeps {
  fetcher: WebFetcher;
  robots: RobotsCache;
  polite: PoliteScheduler;
  now?: () => Date;
}

function describe(res: Extract<FetchResult, { ok: false }>) {
  const parts: string[] = [res.reason.replace(/_/g, " ")];
  if (res.status) parts.push(`HTTP ${res.status}`);
  if (res.detail) parts.push(res.detail);
  return parts.join(" · ");
}

function empty(status: WebsiteEnrichmentStatus, error: string | null, transient: boolean): WebsiteEnrichment {
  return {
    status,
    transient,
    error,
    pagesFetched: 0,
    finalUrl: null,
    fields: {},
    name: null,
    emails: [],
    phones: [],
    addressLine: null,
    postcode: null,
    city: null,
    services: [],
    bookingPlatform: null,
    bookingUrl: null,
    socialLinks: [],
    contactPageUrl: null,
    companyNumber: null,
    legalName: null,
  };
}

export async function enrichWebsite(websiteUrl: string, deps: EnrichDeps): Promise<WebsiteEnrichment> {
  let start: URL;
  try {
    start = new URL(websiteUrl);
  } catch {
    return empty("FAILED", "invalid website URL", false);
  }

  const robots = await deps.robots.get(start.origin);
  if (!robots.policy.isAllowed(start.pathname || "/")) {
    return empty(robots.transient ? "FAILED" : "BLOCKED_BY_ROBOTS", `Not fetched: ${robots.policy.summary}`, robots.transient);
  }
  const delay = Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, (robots.policy.crawlDelaySeconds ?? 0) * 1000));

  await deps.polite.wait(start.hostname, delay);
  const home = await deps.fetcher.fetch(start.toString(), "html");
  if (!home.ok) return empty("FAILED", describe(home), home.transient);

  const out = empty("DONE", null, false);
  out.finalUrl = home.finalUrl;
  out.pagesFetched = 1;
  const errors: string[] = [];
  const pages: { url: string; data: PageExtract }[] = [{ url: home.finalUrl, data: extractPage(home.body, home.finalUrl) }];

  // At most two more pages, same site, allowed by robots.txt.
  const extra = [pages[0].data.contactPageUrl, pages[0].data.servicesPageUrl].filter((u): u is string => Boolean(u));
  for (const url of extra.slice(0, MAX_PAGES_PER_SITE - 1)) {
    const u = new URL(url);
    const policy = u.origin === start.origin ? robots.policy : (await deps.robots.get(u.origin)).policy;
    if (!policy.isAllowed(u.pathname)) {
      errors.push(`${u.pathname}: disallowed by robots.txt`);
      continue;
    }
    await deps.polite.wait(u.hostname, delay);
    const res = await deps.fetcher.fetch(url, "html");
    if (!res.ok) {
      errors.push(`${u.pathname}: ${describe(res)}`);
      continue;
    }
    out.pagesFetched++;
    pages.push({ url: res.finalUrl, data: extractPage(res.body, res.finalUrl) });
  }

  // Merge, keeping the first value found and recording every source.
  const capturedAt = (deps.now?.() ?? new Date()).toISOString();
  const ev = (field: string, value: string, sourceUrl: string, method: string) => addField(out.fields, field, { value, sourceUrl, capturedAt, method });
  for (const { url, data } of pages) {
    if (data.name) {
      out.name ??= data.name.value;
      ev("name", data.name.value, url, data.name.method);
    }
    for (const e of data.emails) {
      if (!out.emails.some((x) => x.value === e.value)) out.emails.push({ value: e.value, sourceUrl: url });
      ev("email", e.value, url, e.method);
    }
    for (const p of data.phones) {
      if (!out.phones.some((x) => x.value === p.value)) out.phones.push({ value: p.value, sourceUrl: url });
      ev("phone", p.value, url, p.method);
    }
    for (const [key, f] of [["addressLine", data.addressLine], ["postcode", data.postcode], ["city", data.city]] as const) {
      if (f) {
        if (out[key] == null) out[key] = f.value;
        ev(key, f.value, url, f.method);
      }
    }
    for (const s of data.services) {
      if (!out.services.includes(s)) out.services.push(s);
      ev("services", s, url, "text");
    }
    if (data.booking) {
      out.bookingPlatform ??= data.booking.platform;
      out.bookingUrl ??= data.booking.url;
      ev("bookingPlatform", data.booking.platform, url, "link");
      ev("bookingUrl", data.booking.url, url, "link");
    }
    for (const s of data.socialLinks) {
      if (!out.socialLinks.includes(s)) out.socialLinks.push(s);
      ev("socialLinks", s, url, "link");
    }
    if (data.contactPageUrl) {
      out.contactPageUrl ??= data.contactPageUrl;
      ev("contactPageUrl", data.contactPageUrl, url, "link");
    }
    if (data.companyNumber) {
      out.companyNumber ??= data.companyNumber.value;
      ev("companyNumber", data.companyNumber.value, url, data.companyNumber.method);
    }
    if (data.legalName) {
      out.legalName ??= data.legalName.value;
      ev("legalName", data.legalName.value, url, data.legalName.method);
    }
  }
  if (errors.length) {
    out.status = "PARTIAL";
    out.error = errors.join("; ");
  }
  return out;
}
