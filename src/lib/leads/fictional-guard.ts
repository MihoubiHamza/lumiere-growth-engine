// Fictional and test records must be visibly fictional: every website and
// email uses a domain reserved for examples (RFC 2606 / RFC 6761) and every
// phone number is in an Ofcom range reserved for drama and fiction.
// This guard always applies to FICTIONAL and TEST records. REAL records are a
// separate path, allowed only while the real-data gate is open
// (src/lib/real-data-gate.ts).

const RESERVED_DOMAINS = ["example.com", "example.org", "example.net"];
const RESERVED_TLDS = [".example", ".test", ".invalid", ".localhost"];

export function isReservedDomain(domain: string): boolean {
  const d = domain.toLowerCase().replace(/\.$/, "");
  if (RESERVED_DOMAINS.some((r) => d === r || d.endsWith(`.${r}`))) return true;
  return RESERVED_TLDS.some((t) => d.endsWith(t));
}

// Ofcom numbers for TV, radio and fiction (E.164 form).
const DRAMA_NUMBER_PATTERNS = [
  /^\+447700900\d{3}$/, // 07700 900000–900999 (mobile)
  /^\+442079460\d{3}$/, // 020 7946 0000–0999 (London)
  /^\+441632960\d{3}$/, // 01632 960000–960999
  /^\+44(113|114|115|116|117|118|121|131|141|151|161)4960\d{3}$/, // 0113–0161 496 0000–0999
  /^\+441914980\d{3}$/, // 0191 498 0000–0999
];

export function isDramaPhoneNumber(e164: string): boolean {
  return DRAMA_NUMBER_PATTERNS.some((re) => re.test(e164));
}

export const FICTIONAL_HINT =
  "Fictional and test records accept fictional contact details only: websites and emails on example.com / example.org / example.net or a .example/.test domain, and phone numbers from Ofcom's drama ranges (for example 07700 900123 or 020 7946 0123).";

export function fictionalProblems(input: {
  websiteDomain?: string | null;
  emails?: string[];
  phones?: string[];
}): string[] {
  const problems: string[] = [];
  if (input.websiteDomain && !isReservedDomain(input.websiteDomain)) {
    problems.push(`Website domain "${input.websiteDomain}" is not a reserved example domain.`);
  }
  for (const email of input.emails ?? []) {
    const domain = email.split("@")[1] ?? "";
    if (!isReservedDomain(domain)) problems.push(`Email "${email}" is not on a reserved example domain.`);
  }
  for (const phone of input.phones ?? []) {
    if (!isDramaPhoneNumber(phone)) problems.push(`Phone "${phone}" is not in an Ofcom drama range.`);
  }
  return problems;
}
