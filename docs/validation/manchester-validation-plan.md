# First real-world validation: Manchester (prepared, NOT run)

**Blocked.** Run this only after:

1. the Algerian legal questions are answered (`../compliance/algeria-law-18-07.md`);
2. the owner approves the implementation and safeguards; and
3. the owner sets both real-data keys.

No emails, calls or messages to any business, ever, as part of this validation.

## Setup

- Extract: Geofabrik `greater-manchester-latest.osm.pbf` in `.data/osm/`. Record the download date and Geofabrik's terms.
- Job: OpenStreetMap extract · City + radius · Manchester · 5 km · Hairdressers, Beauty salons, Nail salons · max 50 · read websites · Companies House on (needs `CH_API_KEY`).
- Don't import yet. Measure first, on the job page.

## How to measure (by hand, on a sample)

| Metric | Method | Target to discuss |
|---|---|---|
| Discovery accuracy | For each of the 50: is it a real, operating salon in the right category? Check the business's own site, or Street View by hand. | ≥ 90 % |
| Duplicate rate | Share of results flagged as duplicates; check each flag is right (true / false positive). | flags ≥ 90 % correct |
| Website availability | Share with a website; share where enrichment succeeded (DONE/PARTIAL); list the failure reasons. | report only |
| Contact completeness | Share with a public email; with a phone; with both; with neither. | report only |
| Booking-platform accuracy | For 20 sites with a platform detected and 10 without: open the site and confirm. | ≥ 90 % precision |
| Qualification accuracy | Owner rates 20 records high/medium/low without seeing the score; compare with the score bands. | discuss |
| Companies House | Check every MATCHED and POSSIBLE result by hand. | 0 wrong MATCHED |

## Record

A dated results file in `docs/validation/`, with:
- the job id and the extract date;
- the numbers above;
- every false positive and false negative, with notes;
- what to change before scaling up.

Delete the job's candidates afterwards if they won't be imported.
