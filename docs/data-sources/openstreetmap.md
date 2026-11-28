# OpenStreetMap as the first discovery source (Phase 2): research notes

**Status:** research only. Nothing is built yet. Phase 2 starts only after the owner reviews this.

## How we would get the data
- **Not** the public Nominatim API: its usage policy forbids bulk or systematic queries and scraping.
- **Not** heavy queries on the public Overpass instances.
- **Use a regional extract** from Geofabrik: `europe/great-britain` (`.osm.pbf`, about 2 GB; covers Great Britain and Northern Ireland, but not the Isle of Man or the Channel Islands). Download once, filter locally (e.g. `osmium tags-filter` for `shop=hairdresser`, `shop=beauty`, `shop=massage`…), and re-download at most when Geofabrik updates.
- Geofabrik's own download terms and fair-use expectations must be read and recorded before the first download.

## Licence (ODbL 1.0)
- OSM data is under the Open Database Licence and may be used for any purpose, including commercial.
- **Internal use** (inside Lumière only) is not "public use": no share-alike duty and, per the OSMF guidance, no attribution duty.
- If we ever **publish** anything derived (a map, a public list, a dataset shared with others), we must:
  - attribute: "© OpenStreetMap contributors, ODbL";
  - offer the derivative database under ODbL when it is made public.
- A filtered salon list is a **derivative database**. Keep it internal.
- The CRM stores each lead's OSM id and the extract date as the source (`BusinessSource`), with `licence = "ODbL-1.0"`.

## Data protection caveat
- OSM tags can include a sole trader's name, phone or email. Those are personal data under UK GDPR **and** fall under Algerian Law 18-07 art. 37/44. This is blocked until the questions in `../compliance/algeria-law-18-07.md` are answered.

## Open checks before Phase 2
1. Read and record Geofabrik's current terms and the extract update cadence.
2. Confirm the OSMF attribution guideline for our exact use, from the live page.
3. Decide which tags count as a salon.
4. Decide how OSM ids map to our duplicate detection, given that OSM nodes and ways can both describe one shop.

## Sources
- Geofabrik Great Britain extract: https://download.geofabrik.de/europe/great-britain.html
- OSMF Licence and Legal FAQ: https://osmfoundation.org/wiki/Licence/Licence_and_Legal_FAQ
- OSMF Attribution Guidelines: https://osmfoundation.org/wiki/Licence/Attribution_Guidelines
- OSM community attribution advice: https://wiki.openstreetmap.org/wiki/Community_attribution_advice
