# OpenStreetMap: the first discovery source

**Status (Phase 2):** built and tested on **fictional fixtures** only. Reading real extracts is behind the real-data gate (off).

## How data is read

| Method | Used? | Why |
|---|---|---|
| **Geofabrik regional extract** (`.osm.pbf`), read locally | **Yes** (real mode) | Download once, read offline. No load on OSM servers. |
| Public **Overpass API** | No | Its usage guidance says commercial users should run their own instance or pay for a service. Lumière is commercial. |
| Public **Nominatim** | No | Its policy forbids bulk or systematic use. |
| Scraping Google Maps, Fresha, Treatwell, Booksy, LinkedIn | No | Forbidden by their terms. |

- Reader: `src/lib/discovery/osm/sources.ts` (`PbfExtractSource`, using `osm-pbf-parser-node`).
- It makes two streaming passes:
  1. find matching nodes and ways;
  2. collect the coordinates of the ways' nodes, so each way gets a centre point.
- Relations are skipped (rare for shops).
- **No geocoding service.** A radius search uses a built-in list of approximate UK city centres (`osm/area.ts`). Other options: a postcode area or district ("M", "M4"), or the `addr:city` tag.

### When the gate is open (not now)

1. Download a small regional extract from https://download.geofabrik.de/europe/great-britain/england.html (for Manchester: `greater-manchester-latest.osm.pbf`). Read and record Geofabrik's terms first.
2. Put it in `.data/osm/` (git-ignored).
3. In Find Leads, choose "OpenStreetMap extract" and the file.

## Tags (checked against the OSM wiki)

| Our category | Tags |
|---|---|
| Hairdresser | `shop=hairdresser` |
| Barbershop (optional) | `shop=hairdresser` + `hairdresser=barber`; older data: `shop=hairdresser` + `male=yes` (not `female=yes`, not `unisex`); non-standard `shop=barber` |
| Nail salon | `shop=beauty` + `beauty=nails` (nails only); non-standard `shop=nails` |
| Beauty salon | any other `shop=beauty` (`beauty=waxing;skin_care;lashes…`) |

- **Skipped:** `disused:shop`, `was:shop`, `disused=yes`, `abandoned=yes`, and retail shops such as `shop=cosmetics`.
- `beauty=*` values become services (nails → Nails, skin_care → Facials…). A `beauty=*` tag on a hairdresser keeps it a hairdresser.
- **Fields read:**
  - name: `name`, falling back to `brand`;
  - website: `website`, `contact:website`, `url`;
  - phone: `phone`, `contact:phone`, `contact:mobile`;
  - email: `email`, `contact:email`;
  - address: `addr:*`;
  - social links: `contact:facebook` / `instagram`.
- A Facebook or booking-platform "website" is recorded as a social or booking link, not as the business's own site.

## Honest handling of missing and outdated data

- No name → "Unnamed hair salon (node/…)", flagged for review.
- No address, or no contact details at all → flagged.
- Last edited more than 3 years ago → flagged "may be out of date".
- `brand` / `brand:wikidata` → flagged "may be a chain" (`brand:wikidata` sets independence to Chain on import).

## Licence and attribution (ODbL 1.0)

- Every candidate and imported source stores: the source URL (`openstreetmap.org/node/…`), licence `ODbL-1.0`, the discovery date, and the OSM last-edit date.
- The Find Leads pages show "© OpenStreetMap contributors, ODbL 1.0".
- Internal use only: the filtered salon list is a derivative database and must not be published. Publishing would trigger share-alike and attribution duties.
- **Fictional fixtures link to `osm-fixture.example`, never to real OSM objects.** A real node with the same number would be an unrelated real place.

## Sources

- OSM wiki: [shop=hairdresser](https://wiki.openstreetmap.org/wiki/Tag:shop=hairdresser), [shop=beauty](https://wiki.openstreetmap.org/wiki/Tag:shop=beauty), [Key:beauty](https://wiki.openstreetmap.org/wiki/Key:beauty)
- [Overpass API usage (OSM wiki)](https://wiki.openstreetmap.org/wiki/Overpass_API) and [Overpass commons](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html)
- [Geofabrik Great Britain](https://download.geofabrik.de/europe/great-britain.html)
- [OSMF Licence and Legal FAQ](https://osmfoundation.org/wiki/Licence/Licence_and_Legal_FAQ) and [Attribution Guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines)
