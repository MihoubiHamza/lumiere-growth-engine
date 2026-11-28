// Area filters for discovery. No geocoding service is used: city centres come
// from a small built-in list of approximate UK city-centre coordinates.

export interface LatLon {
  lat: number;
  lon: number;
}

/** Approximate city-centre coordinates (WGS84) for radius searches. */
export const UK_CITIES: Record<string, LatLon> = {
  aberdeen: { lat: 57.1497, lon: -2.0943 },
  bath: { lat: 51.3811, lon: -2.359 },
  belfast: { lat: 54.5973, lon: -5.9301 },
  birmingham: { lat: 52.4862, lon: -1.8904 },
  bolton: { lat: 53.5769, lon: -2.4282 },
  bradford: { lat: 53.795, lon: -1.7594 },
  brighton: { lat: 50.8225, lon: -0.1372 },
  bristol: { lat: 51.4545, lon: -2.5879 },
  cambridge: { lat: 52.2053, lon: 0.1218 },
  cardiff: { lat: 51.4816, lon: -3.1791 },
  coventry: { lat: 52.4068, lon: -1.5197 },
  derby: { lat: 52.9225, lon: -1.4746 },
  dundee: { lat: 56.462, lon: -2.9707 },
  edinburgh: { lat: 55.9533, lon: -3.1883 },
  exeter: { lat: 50.7184, lon: -3.5339 },
  glasgow: { lat: 55.8642, lon: -4.2518 },
  hull: { lat: 53.7676, lon: -0.3274 },
  leeds: { lat: 53.8008, lon: -1.5491 },
  leicester: { lat: 52.6369, lon: -1.1398 },
  liverpool: { lat: 53.4084, lon: -2.9916 },
  london: { lat: 51.5072, lon: -0.1276 },
  manchester: { lat: 53.4808, lon: -2.2426 },
  "milton keynes": { lat: 52.0406, lon: -0.7594 },
  newcastle: { lat: 54.9783, lon: -1.6178 },
  "newcastle upon tyne": { lat: 54.9783, lon: -1.6178 },
  norwich: { lat: 52.6309, lon: 1.2974 },
  nottingham: { lat: 52.9548, lon: -1.1581 },
  oxford: { lat: 51.752, lon: -1.2577 },
  plymouth: { lat: 50.3755, lon: -4.1427 },
  portsmouth: { lat: 50.8198, lon: -1.088 },
  preston: { lat: 53.7632, lon: -2.7031 },
  reading: { lat: 51.4543, lon: -0.9781 },
  salford: { lat: 53.4875, lon: -2.2901 },
  sheffield: { lat: 53.3811, lon: -1.4701 },
  southampton: { lat: 50.9097, lon: -1.4044 },
  stockport: { lat: 53.4106, lon: -2.1575 },
  "stoke-on-trent": { lat: 53.0027, lon: -2.1794 },
  sunderland: { lat: 54.9069, lon: -1.3838 },
  swansea: { lat: 51.6214, lon: -3.9436 },
  wolverhampton: { lat: 52.5862, lon: -2.1288 },
  york: { lat: 53.96, lon: -1.0873 },
};

export function cityCentre(name: string): LatLon | null {
  return UK_CITIES[name.trim().toLowerCase()] ?? null;
}

export function distanceKm(a: LatLon, b: LatLon): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type AreaFilter =
  | { mode: "CITY_RADIUS"; city: string; centre: LatLon; radiusKm: number }
  | { mode: "POSTCODE_PREFIX"; prefix: string }
  | { mode: "CITY_TAG"; city: string };

/** Outward code of a UK postcode ("M4 9ZA" → "M4"). */
export function outwardCode(postcode: string | null | undefined): string | null {
  if (!postcode) return null;
  const compact = postcode.toUpperCase().replace(/\s+/g, "");
  if (compact.length < 5) return compact || null;
  return compact.slice(0, -3);
}

export function matchesArea(
  c: { lat?: number | null; lon?: number | null; postcode?: string | null; city?: string | null },
  area: AreaFilter,
): boolean {
  switch (area.mode) {
    case "CITY_RADIUS":
      if (c.lat == null || c.lon == null) return false;
      return distanceKm(area.centre, { lat: c.lat, lon: c.lon }) <= area.radiusKm;
    case "POSTCODE_PREFIX": {
      const out = outwardCode(c.postcode);
      if (!out) return false;
      const p = area.prefix.toUpperCase().replace(/\s+/g, "");
      // Letters only ("M", "LS") = postcode area; with digits ("M4") = exact district.
      return /\d/.test(p) ? out === p : out.replace(/\d.*$/, "") === p;
    }
    case "CITY_TAG":
      return (c.city ?? "").trim().toLowerCase() === area.city.trim().toLowerCase();
  }
}
