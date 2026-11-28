# Website enrichment

**Status (Phase 2):** tested against fictional sites and a local test server. Real websites are only read when the real-data gate is open.

## What it does, per business

1. Fetch `robots.txt` for the site and follow it (RFC 9309).
   - Our token is `LumiereGrowthBot`.
   - A 404 means everything is allowed. A 401 or 403 is treated as "keep out", which is stricter than the RFC.
   - Server errors and timeouts mean "don't fetch now, retry later".
2. Fetch the homepage.
3. Fetch at most **2 more pages on the same site**: the contact page and the services/prices page, if the homepage links to them and robots.txt allows them.

## Limits (src/lib/discovery/web/fetcher.ts)

| Limit | Value |
|---|---|
| Pages per site | 3 |
| Gap between requests to one host | 2 s minimum (or the site's Crawl-delay, capped at 10 s) |
| Sites at the same time | 2 (worker concurrency) |
| Total timeout per request | 10 s |
| Maximum page size | 1.5 MB (200 KB for robots.txt), enforced while streaming |
| Content types | HTML only (plain text for robots.txt) |
| Redirects | 3 at most |
| Addresses | public IPs only: private, loopback, link-local and reserved ranges are refused (this prevents server-side request forgery) |
| Ports and schemes | http/https on ports 80/443; no credentials in the URL |
| Never | log in, keep cookies, run JavaScript, download images/scripts/styles, solve CAPTCHAs, fetch social media pages |

The User-Agent identifies the bot as low-rate, robots.txt-respecting business research. It contains no personal contact details.

## What is extracted (src/lib/discovery/web/extract.ts)

| Field | How |
|---|---|
| Name | schema.org JSON-LD, then `og:site_name`, then `<title>` |
| Email | JSON-LD, `mailto:` links, visible text. Placeholders like `you@…`, image names and tracker addresses are ignored. **Never constructed or guessed.** |
| Phone | JSON-LD, `tel:` links, UK numbers in visible text (at most 3) |
| Address, postcode, town | JSON-LD, then the `<address>` element, then a postcode in the text |
| Services | words from a fixed salon-services vocabulary found on the page (`src/lib/leads/services-vocab.ts`) |
| Booking platform and URL | links, scripts or iframes pointing to Fresha, Treatwell, Booksy, Phorest, Timely, Setmore, Square, Vagaro, Salonized and others (19 platforms) |
| Social links | links to Instagram, Facebook, TikTok… listed on the site (share buttons ignored). Recorded as links only. |
| Contact page | a same-site link whose path or text says contact / find us / get in touch |
| Company number, legal name | "Company No.", "Registered in England and Wales No.…", "… Ltd" in the page text |

Every value is stored with the page URL, the time it was read and the method (`json-ld`, `mailto`, `text`…). Emails that are not role addresses are flagged "may identify a person".

## Failures

- Each failure is recorded and the business keeps its record. Its enrichment status is FAILED, BLOCKED_BY_ROBOTS or PARTIAL.
- **Temporary failures** (timeout, 5xx, 429, network) are retried by the queue, 3 attempts in total with growing delays.
- **Permanent failures** (404, too large, not HTML, private address, too many redirects) are not retried.
- One failed website never stops the job.

## Known limits

- The DNS check happens before the request, so a hostile DNS server could still switch addresses in between (DNS rebinding). The size, time and type limits still apply.
- Pages that only render with JavaScript show little or nothing.
- The address from free text is limited to a postcode unless the site uses JSON-LD or `<address>`.
