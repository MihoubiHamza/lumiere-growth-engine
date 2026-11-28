import { describe, expect, it } from "vitest";
import { classifyOsmTags } from "@/lib/discovery/osm/categories";
import { parseOsmElement, independenceFromTags } from "@/lib/discovery/osm/parse";
import { cityCentre, distanceKm, matchesArea, outwardCode, type AreaFilter } from "@/lib/discovery/osm/area";
import { FIXTURE_OSM_ELEMENTS } from "@/lib/discovery/fixtures/osm-manchester";
import { FixtureOsmSource } from "@/lib/discovery/osm/sources";

const NOW = new Date("2026-11-28T12:00:00Z");

describe("OSM tag classification", () => {
  it.each([
    [{ shop: "hairdresser" }, "HAIR_SALON"],
    [{ shop: "hairdresser", hairdresser: "barber" }, "BARBER"],
    [{ shop: "hairdresser", male: "yes" }, "BARBER"],
    [{ shop: "hairdresser", male: "yes", female: "yes" }, "HAIR_SALON"],
    [{ shop: "hairdresser", male: "yes", hairdresser: "unisex" }, "HAIR_SALON"],
    [{ shop: "hairdresser", beauty: "nails" }, "HAIR_SALON"],
    [{ shop: "barber" }, "BARBER"],
    [{ shop: "beauty" }, "BEAUTY_SALON"],
    [{ shop: "beauty", beauty: "nails" }, "NAIL_SALON"],
    [{ shop: "beauty", beauty: "nails;waxing" }, "BEAUTY_SALON"],
    [{ shop: "nails" }, "NAIL_SALON"],
  ])("%o → %s", (tags, category) => {
    expect(classifyOsmTags(tags as Record<string, string>)?.category).toBe(category);
  });

  it.each([
    [{ "disused:shop": "hairdresser" }],
    [{ "was:shop": "beauty" }],
    [{ shop: "hairdresser", disused: "yes" }],
    [{ shop: "cosmetics" }],
    [{ amenity: "clinic" }],
    [{}],
  ])("skips %o", (tags) => {
    expect(classifyOsmTags(tags as Record<string, string>)).toBeNull();
  });

  it("explains non-standard tags", () => {
    expect(classifyOsmTags({ shop: "nails" })?.reason).toMatch(/non-standard/);
    expect(classifyOsmTags({ shop: "hairdresser", male: "yes" })?.reason).toMatch(/older barber tagging/);
  });
});

describe("parsing an OSM element", () => {
  const byId = (id: number) => FIXTURE_OSM_ELEMENTS.find((e) => e.id === id)!;

  it("reads name, website, phone, address and records provenance", () => {
    const d = parseOsmElement(byId(9000001), NOW)!;
    expect(d).toMatchObject({
      sourceRef: "node/9000001",
      sourceUrl: "https://www.openstreetmap.org/node/9000001",
      name: "Ancoats Hair Loft",
      category: "HAIR_SALON",
      websiteUrl: "https://www.ancoatshairloft.example/",
      websiteDomain: "ancoatshairloft.example",
      phone: "+441614960301",
      addressLine: "12 Fictional Row",
      city: "Manchester",
      postcode: "M4 9ZA",
    });
    expect(d.fields.phone[0]).toEqual({ value: "+441614960301", sourceUrl: d.sourceUrl, capturedAt: NOW.toISOString(), method: "osm:phone" });
    expect(d.reviewReasons).toEqual([]);
  });

  it("uses contact:* tags and lists beauty services", () => {
    expect(parseOsmElement(byId(9000005), NOW)?.websiteUrl).toBe("https://deansgatehair.example/");
    expect(parseOsmElement(byId(9000004), NOW)?.services).toEqual(["Waxing", "Nails", "Facials"]);
  });

  it("treats a Facebook 'website' as a social link, not a website", () => {
    const d = parseOsmElement(byId(9000021), NOW)!;
    expect(d.websiteUrl).toBeNull();
    expect(d.socialLinks).toEqual(["https://www.facebook.com/hulmehairstudio.example"]);
    expect(d.reviewReasons.join()).toMatch(/not the business's own site/);
  });

  it("is honest about missing and old data", () => {
    const unnamed = parseOsmElement(byId(9000008), NOW)!;
    expect(unnamed.name).toBe("Unnamed hair salon (node/9000008)");
    expect(unnamed.reviewReasons).toEqual(
      expect.arrayContaining(["No name in OpenStreetMap", "No street address or postcode in OpenStreetMap", "No website, phone or email in OpenStreetMap"]),
    );
    expect(parseOsmElement(byId(9000009), NOW)?.reviewReasons.join()).toMatch(/last edited 2017-03-04/);
  });

  it("flags brands as possible chains", () => {
    const d = parseOsmElement(byId(9000020), NOW)!;
    expect(d.reviewReasons.join()).toMatch(/may be a chain/);
    expect(independenceFromTags(d.rawTags)).toBe("CHAIN");
    expect(independenceFromTags({ shop: "beauty" })).toBe("UNKNOWN");
  });

  it("skips non-salons", () => {
    expect(parseOsmElement(byId(9000012), NOW)).toBeNull();
    expect(parseOsmElement(byId(9000013), NOW)).toBeNull();
  });
});

describe("area filters", () => {
  const manchester = cityCentre("Manchester")!;
  const radius: AreaFilter = { mode: "CITY_RADIUS", city: "Manchester", centre: manchester, radiusKm: 10 };

  it("computes distances", () => {
    expect(distanceKm(manchester, cityCentre("Leeds")!)).toBeGreaterThan(55);
    expect(distanceKm(manchester, cityCentre("Stockport")!)).toBeLessThan(10);
  });

  it("filters by radius, postcode area/district and address city", () => {
    expect(matchesArea({ lat: 53.4106, lon: -2.1575 }, radius)).toBe(true);
    expect(matchesArea({ lat: 53.8008, lon: -1.5491 }, radius)).toBe(false);
    expect(matchesArea({ lat: null, lon: null }, radius)).toBe(false);
    expect(matchesArea({ postcode: "M4 9ZA" }, { mode: "POSTCODE_PREFIX", prefix: "M" })).toBe(true);
    expect(matchesArea({ postcode: "MK9 9ZZ" }, { mode: "POSTCODE_PREFIX", prefix: "M" })).toBe(false);
    expect(matchesArea({ postcode: "M14 9ZP" }, { mode: "POSTCODE_PREFIX", prefix: "M1" })).toBe(false);
    expect(matchesArea({ postcode: "M1 9ZB" }, { mode: "POSTCODE_PREFIX", prefix: "m1" })).toBe(true);
    expect(matchesArea({ city: "salford" }, { mode: "CITY_TAG", city: "Salford" })).toBe(true);
    expect(outwardCode("SE15 9ZZ")).toBe("SE15");
  });

  it("selects the expected fictional Manchester salons", async () => {
    const wanted = new Set(["HAIR_SALON", "BEAUTY_SALON", "NAIL_SALON"]);
    const found: string[] = [];
    for await (const el of new FixtureOsmSource(FIXTURE_OSM_ELEMENTS).elements()) {
      const d = parseOsmElement(el, NOW);
      if (d && wanted.has(d.category) && matchesArea(d, radius)) found.push(d.sourceRef);
    }
    expect(found).toHaveLength(18);
    expect(found).not.toContain("node/9000002"); // barber not selected
    expect(found).not.toContain("node/9000017"); // Leeds
  });
});
