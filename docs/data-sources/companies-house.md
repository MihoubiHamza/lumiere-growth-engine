# Companies House enrichment (optional)

**Status (Phase 2):** tested against a fictional register and a local test server. Real calls need the real-data gate **and** a free API key (`CH_API_KEY` in `.env`).

## API

- Companies House Public Data API, free.
- Endpoints used: `GET /company/{number}` and `GET /search/companies?q=`.
- The key is sent with HTTP Basic auth as the username, with an empty password.
- Rate: at most one request every 0.6 s, well under the published 600 requests per 5 minutes. A 429 or 5xx is a temporary error and is retried.
- **Never fetched:** officers, people with significant control, filing history. They are not needed and would be personal data.
- **Getting a key needs a Companies House account.** Only the owner can create it. Then read and record the current developer terms.

## Matching rules (conservative)

| Result | When | Effect on import |
|---|---|---|
| `MATCHED_BY_WEBSITE_NUMBER` | the company number is printed on the business's **own website**, the register has it, **and** the register name is similar (≥ 60 %) or the registered-office postcode is the same | company number, registered name, status and legal form are recorded. **Legal status stays UNVERIFIED.** |
| `POSSIBLE_MATCH` | a number on the site belongs to an unrelated name, **or** a register name is very similar (≥ 85 %) at the same postcode with no number on the site | nothing is copied; the note says "verify by hand" |
| `NO_RELIABLE_MATCH` | anything else | nothing is copied |

- A similar name alone is never treated as proof.
- No result here decides whether a business is a corporate subscriber or may receive marketing. That stays a manual decision (Lead page → Legal status → Record verification).
- Fictional mode links to `companies-house-fixture.example`, not to the real register.
