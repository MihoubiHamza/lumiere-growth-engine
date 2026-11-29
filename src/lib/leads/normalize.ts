// Normalisation used for search, duplicate detection and storage.

const LEGAL_SUFFIXES = /\b(limited|ltd|llp|plc|l\.?l\.?p|co|company|the)\b/g;

export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9؀-ۿ]+/g, " ")
    .replace(LEGAL_SUFFIXES, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    if (!url.hostname.includes(".")) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export function domainOf(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const url = normalizeUrl(rawUrl);
  if (!url) return null;
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

// Shared platforms: two salons on the same booking/social platform are not duplicates.
export const SHARED_PLATFORM_DOMAINS = new Set([
  "facebook.com",
  "instagram.com",
  "fresha.com",
  "treatwell.co.uk",
  "booksy.com",
  "phorest.com",
  "timely.com",
  "gettimely.com",
  "setmore.com",
  "square.site",
  "wixsite.com",
  "linktr.ee",
  "google.com",
  "business.site",
]);

export function isSharedPlatformDomain(domain: string | null): boolean {
  if (!domain) return false;
  for (const d of SHARED_PLATFORM_DOMAINS) if (domain === d || domain.endsWith(`.${d}`)) return true;
  return false;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  return EMAIL_RE.test(v) && v.length <= 254 ? v : null;
}

/** UK-first phone normalisation to E.164. Returns null when it can't be read. */
export function normalizePhone(raw: string, countryCode = "GB"): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const plus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (plus) {
    // keep as is
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (countryCode === "GB" && digits.startsWith("0")) {
    digits = `44${digits.slice(1)}`;
  } else if (countryCode === "GB" && digits.startsWith("44")) {
    // already has country code
  } else {
    return null;
  }
  // UK numbers never start with 0 after the country code: "+44 (0)113…" and "0044 (0)113…" drop the trunk 0.
  if (digits.startsWith("440")) digits = `44${digits.slice(3)}`;
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

export function normalizePostcode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (compact.length < 5 || compact.length > 7) return raw.trim().toUpperCase() || null;
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

const ROLE_LOCAL_PARTS = new Set([
  "info", "hello", "hi", "contact", "enquiries", "enquiry", "inquiries", "bookings", "booking",
  "appointments", "reception", "admin", "office", "salon", "studio", "team", "mail", "support",
  "sales", "accounts", "help", "frontdesk",
]);

/** Suggests GENERIC_BUSINESS for role addresses (info@, bookings@). Never guesses NAMED_PERSON. */
export function suggestEmailKind(email: string): "GENERIC_BUSINESS" | "UNKNOWN" {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  return ROLE_LOCAL_PARTS.has(local) ? "GENERIC_BUSINESS" : "UNKNOWN";
}

/** Trigram Dice similarity between two normalised strings (0..1). */
export function nameSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (s: string) => {
    const padded = `  ${s} `;
    const out = new Map<string, number>();
    for (let i = 0; i < padded.length - 2; i++) {
      const g = padded.slice(i, i + 3);
      out.set(g, (out.get(g) ?? 0) + 1);
    }
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  let overlap = 0;
  let total = 0;
  for (const [g, n] of ga) {
    overlap += Math.min(n, gb.get(g) ?? 0);
    total += n;
  }
  for (const n of gb.values()) total += n;
  return total === 0 ? 0 : (2 * overlap) / total;
}

const ADDRESS_WORDS: [RegExp, string][] = [
  [/\bstreet\b/g, "st"],
  [/\broad\b/g, "rd"],
  [/\bavenue\b/g, "ave"],
  [/\blane\b/g, "ln"],
  [/\bplace\b/g, "pl"],
  [/\bsquare\b/g, "sq"],
  [/\bterrace\b/g, "ter"],
];

/** Lower-case street address with common abbreviations, for duplicate matching. */
export function normalizeAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let v = raw.toLowerCase().replace(/[.,#']/g, " ").replace(/\s+/g, " ").trim();
  for (const [re, short] of ADDRESS_WORDS) v = v.replace(re, short);
  return v || null;
}
