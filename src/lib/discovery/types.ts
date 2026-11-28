// Shared types for discovery. A "candidate" is a business found by discovery
// that is not in the CRM yet.

/** One piece of evidence for a field: what, where it was found, when, how. */
export interface FieldValue {
  value: string;
  sourceUrl: string;
  capturedAt: string; // ISO timestamp
  method: string; // e.g. "osm:phone", "mailto", "json-ld", "text"
}

export type FieldMap = Record<string, FieldValue[]>;

export function addField(map: FieldMap, field: string, v: FieldValue) {
  const list = (map[field] ??= []);
  if (!list.some((x) => x.value === v.value && x.sourceUrl === v.sourceUrl)) list.push(v);
}

export function mergeFields(a: FieldMap, b: FieldMap): FieldMap {
  const out: FieldMap = JSON.parse(JSON.stringify(a));
  for (const [k, list] of Object.entries(b)) for (const v of list) addField(out, k, v);
  return out;
}

/** A normalised OSM element (node or way centroid). */
export interface OsmElement {
  type: "node" | "way";
  id: number;
  lat?: number;
  lon?: number;
  tags: Record<string, string>;
  timestamp?: string;
}

export const OSM_LICENCE = "ODbL-1.0";
export const OSM_ATTRIBUTION = "© OpenStreetMap contributors, ODbL 1.0";

export const OSM_URL_BASE = "https://www.openstreetmap.org";
/** Fictional fixture records link to a fictional host, never to a real OSM object. */
export const FIXTURE_OSM_URL_BASE = "https://osm-fixture.example";

export function osmUrl(type: string, id: number | string, base = OSM_URL_BASE) {
  return `${base}/${type}/${id}`;
}
