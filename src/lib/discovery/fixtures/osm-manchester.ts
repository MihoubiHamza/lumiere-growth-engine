// FICTIONAL OpenStreetMap-style data around Manchester, for fictional-mode
// discovery and tests. Every business, address, website and phone number is
// invented: websites use .example domains and phones use Ofcom's drama range
// 0161 496 0000–0999. Each item exercises a specific case (see the comments).
import type { OsmElement } from "../types";

const RECENT = "2026-06-01T10:00:00Z";

export const FIXTURE_OSM_ELEMENTS: OsmElement[] = [
  // Full record; site has JSON-LD, Fresha link and a company number that matches Companies House.
  { type: "node", id: 9000001, lat: 53.4851, lon: -2.2301, timestamp: RECENT, tags: { shop: "hairdresser", name: "Ancoats Hair Loft", website: "https://www.ancoatshairloft.example", phone: "0161 496 0301", "addr:housenumber": "12", "addr:street": "Fictional Row", "addr:city": "Manchester", "addr:postcode": "M4 9ZA" } },
  // Barber (approved tagging); Companies House has a similar name at the same postcode → possible match only.
  { type: "node", id: 9000002, lat: 53.4839, lon: -2.2357, timestamp: RECENT, tags: { shop: "hairdresser", hairdresser: "barber", name: "Northern Quarter Barbers", website: "https://nqbarbers.example", "addr:housenumber": "3", "addr:street": "Example Lane", "addr:city": "Manchester", "addr:postcode": "M1 9ZB" } },
  // Nail salon; its robots.txt disallows everything → enrichment blocked.
  { type: "node", id: 9000003, lat: 53.4772, lon: -2.2489, timestamp: RECENT, tags: { shop: "beauty", beauty: "nails", name: "Polished Nail Studio", website: "https://polishednails.example", "addr:postcode": "M2 9ZC", "addr:city": "Manchester" } },
  // Beauty salon mapped as a building (way); site lists a generic and a named email.
  { type: "way", id: 9000004, lat: 53.4702, lon: -2.2365, timestamp: RECENT, tags: { shop: "beauty", beauty: "waxing;nails;skin_care", name: "Glow & Go Beauty", website: "https://glowandgo.example", "addr:housenumber": "40", "addr:street": "Sample Street", "addr:city": "Manchester", "addr:postcode": "M15 9ZD" } },
  // Website always times out → retried, then marked failed.
  { type: "node", id: 9000005, lat: 53.4799, lon: -2.2486, timestamp: RECENT, tags: { shop: "hairdresser", name: "Deansgate Hair Co", "contact:website": "https://deansgatehair.example", "contact:phone": "0161 496 0305", "addr:postcode": "M3 9ZE", "addr:city": "Manchester" } },
  // Same business as the CRM sample lead "Velvet & Vine Hair Studio" → duplicate of an existing lead.
  { type: "node", id: 9000006, lat: 53.4862, lon: -2.2271, timestamp: RECENT, tags: { shop: "hairdresser", name: "Velvet & Vine Hair Studio", website: "https://www.velvetvine.example", phone: "0161 496 0101", "addr:postcode": "M4 9ZZ", "addr:city": "Manchester" } },
  // No website: phone only.
  { type: "node", id: 9000007, lat: 53.4831, lon: -2.2741, timestamp: RECENT, tags: { shop: "hairdresser", name: "Salford Curls", phone: "0161 496 0307", "addr:housenumber": "7", "addr:street": "Placeholder Road", "addr:city": "Salford", "addr:postcode": "M5 9ZF" } },
  // No name, no contact details → needs review.
  { type: "node", id: 9000008, lat: 53.4746, lon: -2.2502, timestamp: RECENT, tags: { shop: "hairdresser" } },
  // Last edited in 2017 → flagged as possibly out of date.
  { type: "node", id: 9000009, lat: 53.4589, lon: -2.2908, timestamp: "2017-03-04T09:00:00Z", tags: { shop: "hairdresser", name: "Old Trafford Trims", phone: "0161 496 0309", "addr:postcode": "M16 9ZG", "addr:city": "Manchester" } },
  // Website returns a page larger than the size limit → enrichment failed.
  { type: "node", id: 9000010, lat: 53.4412, lon: -2.2771, timestamp: RECENT, tags: { shop: "beauty", beauty: "lashes;brows", name: "Chorlton Beauty Lounge", website: "https://chorltonbeauty.example", "addr:postcode": "M21 9ZH", "addr:city": "Manchester" } },
  // Website fails once (503) then works → retry succeeds. Uses Phorest.
  { type: "node", id: 9000011, lat: 53.4183, lon: -2.2311, timestamp: RECENT, tags: { shop: "hairdresser", name: "Didsbury Blow Dry Bar", website: "https://didsburyblowdry.example", "addr:postcode": "M20 9ZJ", "addr:city": "Manchester" } },
  // Closed shop (disused: prefix) → skipped.
  { type: "node", id: 9000012, lat: 53.4801, lon: -2.2401, timestamp: RECENT, tags: { "disused:shop": "hairdresser", name: "Closed Cuts" } },
  // Retail cosmetics shop → not a salon, skipped.
  { type: "node", id: 9000013, lat: 53.4811, lon: -2.2411, timestamp: RECENT, tags: { shop: "cosmetics", name: "Beauty Supplies Store" } },
  // Non-standard shop=nails; website serves a PDF, not HTML.
  { type: "node", id: 9000014, lat: 53.4794, lon: -2.2539, timestamp: RECENT, tags: { shop: "nails", name: "Spinningfields Nails", website: "https://spinningfieldsnails.example", "addr:postcode": "M3 9ZK", "addr:city": "Manchester" } },
  // Same salon as 9000001 mapped twice (as a building) → duplicate within the job.
  { type: "way", id: 9000015, lat: 53.4852, lon: -2.2303, timestamp: RECENT, tags: { shop: "hairdresser", name: "Ancoats Hair Loft", website: "https://ancoatshairloft.example/", "addr:postcode": "M4 9ZA" } },
  // Lashes; site uses Setmore and lists the phone in plain text.
  { type: "node", id: 9000016, lat: 53.4558, lon: -2.1925, timestamp: RECENT, tags: { shop: "beauty", beauty: "lashes", name: "Levenshulme Lashes", website: "https://levenshulmelashes.example", "addr:postcode": "M19 9ZL", "addr:city": "Manchester" } },
  // In Leeds → outside a 10 km Manchester radius.
  { type: "node", id: 9000017, lat: 53.8008, lon: -1.5491, timestamp: RECENT, tags: { shop: "hairdresser", hairdresser: "barber", name: "Leeds Road Barbers", phone: "0113 496 0317", "addr:city": "Leeds", "addr:postcode": "LS1 9ZM" } },
  // Barber with older tagging (male=yes), in Stockport (~9 km away).
  { type: "node", id: 9000018, lat: 53.4106, lon: -2.1575, timestamp: RECENT, tags: { shop: "hairdresser", male: "yes", name: "Stockport Style", phone: "0161 496 0318", "addr:city": "Stockport", "addr:postcode": "SK1 9ZN" } },
  // Hair + nails; site redirects to its www. host; uses Square; email only as plain text.
  { type: "node", id: 9000019, lat: 53.4574, lon: -2.2235, timestamp: RECENT, tags: { shop: "hairdresser", beauty: "nails", name: "Rusholme Hair & Beauty", website: "https://rusholmehair.example", "addr:postcode": "M14 9ZP", "addr:city": "Manchester" } },
  // Brand-tagged → may be a chain.
  { type: "node", id: 9000020, lat: 53.5302, lon: -2.2841, timestamp: RECENT, tags: { shop: "beauty", name: "Prestwich Pamper Rooms", brand: "Pamper Rooms Example", "brand:wikidata": "Q000000000", phone: "0161 496 0320", "addr:postcode": "M25 9ZQ", "addr:city": "Manchester" } },
  // Website tag is a Facebook page → recorded as a social link, not a website.
  { type: "node", id: 9000021, lat: 53.4669, lon: -2.2489, timestamp: RECENT, tags: { shop: "hairdresser", name: "Hulme Hair Studio", website: "https://www.facebook.com/hulmehairstudio.example", "addr:postcode": "M15 9ZR", "addr:city": "Manchester" } },
  // Non-standard shop=barber, phone only.
  { type: "node", id: 9000022, lat: 53.4833, lon: -2.3341, timestamp: RECENT, tags: { shop: "barber", name: "Eccles Barber Shop", phone: "0161 496 0322", "addr:city": "Eccles", "addr:postcode": "M30 9ZS" } },
  // Company number on the site belongs to an unrelated company → possible match, flagged.
  { type: "node", id: 9000023, lat: 53.4747, lon: -2.2556, timestamp: RECENT, tags: { shop: "hairdresser", name: "Castlefield Colour Bar", website: "https://castlefieldcolour.example", "addr:postcode": "M3 9ZT", "addr:city": "Manchester" } },
  // Website redirects to a private network address → blocked.
  { type: "node", id: 9000024, lat: 53.4489, lon: -2.2593, timestamp: RECENT, tags: { shop: "beauty", beauty: "waxing", name: "Whalley Range Waxing", website: "https://whalleyrange.example", "addr:postcode": "M16 9ZU", "addr:city": "Manchester" } },
];
