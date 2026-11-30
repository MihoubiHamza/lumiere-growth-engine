# Personal-data inventory (Phase 2)

Which fields can hold personal data, where they come from, and what is blocked until legal review.
"Personal data" here follows UK GDPR and Algerian Law 18-07: any information about an identified or identifiable **natural person**.

## Key distinction

| Kind | Example | Personal data? |
|---|---|---|
| Generic address of a **company** | `info@salon.example`, the salon's landline | Usually not (it identifies the company). Still treated with care: an email may be read by one named person. |
| Anything about a **sole trader or partnership** | their business email, phone, trading address | **Yes.** The business *is* a person. |
| Anything naming or identifying an **individual** | `sam@salon.example`, a mobile number, a stylist's name | **Yes.** |

The app records each contact's kind as `GENERIC_BUSINESS`, `NAMED_PERSON` or `UNKNOWN`. Discovery marks an email `GENERIC_BUSINESS` only when it is a role address (info@, bookings@…). Everything else stays `UNKNOWN` for a human to classify.

## Fields

| Field (table) | Source | Can be personal? | Notes |
|---|---|---|---|
| `name` (Business, DiscoveredBusiness) | OSM `name`, website | Yes for sole traders trading under their own name ("Sam Jones Hair") | |
| `legalName`, `companyNumber`, `companyStatus` | Website footer, Companies House | Company data: no. A sole trader has no company number. | Officers/directors are **not** fetched. |
| `addressLine`, `postcode`, `city`, `lat`/`lon` | OSM, website | Yes when the business is run from a home address | Coordinates are stored only for candidates (for radius search). |
| Contact `value` (email/phone) | OSM `email`/`phone`/`contact:*`, website `mailto:`/`tel:`/text | Yes for named or sole-trader contacts | Never guessed or constructed. |
| `personName` (Contact) | Entered by hand only | **Yes** | Discovery never fills it. |
| `socialLinks` | Links listed on the business's own website | Possibly (a personal Instagram) | Recorded as links only; social pages are **never fetched**. |
| `services`, `bookingPlatform`, `bookingUrl`, `contactPageUrl`, `websiteUrl` | OSM, website | No (business information) | |
| `rawTags` (DiscoveredBusiness) | OSM | Possibly (`operator`, `contact:*`) | Kept for provenance; mapper usernames are **not** stored (and Geofabrik removes them anyway). |
| Notes, reminders, timeline | Entered by the user | Possibly | |
| `User`, `Session`, `LoginAttempt`, `AuditLog` | The owner's own account | Yes (the owner's) | Not prospect data. |

## Processing operations that need legal review before real data

| Operation | Why it needs review |
|---|---|
| Reading an OSM extract that covers the UK | Collects data about UK sole traders (UK GDPR; Law 18-07 scope from Algeria). |
| Fetching salon websites and extracting contacts | The same, plus robots.txt and each site's terms. |
| Companies House lookups | Company data, but matching ties it to a person-run business. |
| Storing the data in the local database in Algeria | Law 18-07 declaration/authorisation (`algeria-law-18-07.md`, Q1 and Q5). |
| Any later copy to foreign hosting, AI APIs or email providers | Art. 44 transfers (Q3). **Not built.** |
| Any outreach | Art. 37 consent, UK PECR and UK GDPR. **Not built.** |

## How the gate works (Phase 2)

- **Fictional mode** (always available) uses only the bundled fictional fixtures. Fictional and test records must pass the fictional-data guard: example domains and Ofcom drama numbers only.
- **Real-data mode** needs both keys:
  1. `.env` contains `LGE_REAL_DATA_GATE=owner-use`, added by the owner by hand;
  2. the owner turns on "Real data" in Settings and types the sentence "I will contact real businesses only where the law allows it". This is audit-logged.
- Either key missing means: no OSM extract reading, no website fetching, no Companies House calls, no record with the `REAL` origin, and no logging of or outreach to real records.
- Since 2026-11-30 (decision 0006) the gate is the owner's own decision for their own use, not a completed legal review.
- The owner can always switch it off; that is also audit-logged.
