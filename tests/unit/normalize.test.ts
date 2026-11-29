import { describe, expect, it } from "vitest";
import {
  domainOf,
  isSharedPlatformDomain,
  nameSimilarity,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  normalizePostcode,
  normalizeUrl,
  suggestEmailKind,
} from "@/lib/leads/normalize";

describe("normalizeName", () => {
  it("lower-cases, strips accents, punctuation and legal suffixes", () => {
    expect(normalizeName("Lumière Hair & Beauty Ltd.")).toBe("lumiere hair and beauty");
    expect(normalizeName("The Copper Comb LIMITED")).toBe("copper comb");
    expect(normalizeName("  Velvet  &  Vine  ")).toBe("velvet and vine");
    expect(normalizeName("O'Brien's Barbers")).toBe("obriens barbers");
  });
  it("keeps Arabic letters", () => {
    expect(normalizeName("صالون النور")).toBe("صالون النور");
  });
});

describe("URLs and domains", () => {
  it("adds https and strips www", () => {
    expect(normalizeUrl("salon.example/path#x")).toBe("https://salon.example/path");
    expect(domainOf("http://WWW.Salon.Example/")).toBe("salon.example");
  });
  it("rejects non-web schemes and bare words", () => {
    expect(normalizeUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeUrl("ftp://salon.example")).toBeNull();
    expect(normalizeUrl("localhost")).toBeNull();
    expect(domainOf("")).toBeNull();
  });
  it("knows shared booking/social platforms", () => {
    expect(isSharedPlatformDomain("fresha.com")).toBe(true);
    expect(isSharedPlatformDomain("uk.fresha.com")).toBe(true);
    expect(isSharedPlatformDomain("salon.example")).toBe(false);
  });
});

describe("normalizePhone", () => {
  it("converts UK national numbers to E.164", () => {
    expect(normalizePhone("07700 900123")).toBe("+447700900123");
    expect(normalizePhone("(0161) 496-0101")).toBe("+441614960101");
    expect(normalizePhone("+44 20 7946 0501")).toBe("+442079460501");
    expect(normalizePhone("0044 113 496 0201")).toBe("+441134960201");
  });
  it("regression: drops the UK trunk 0 written after the country code", () => {
    const canonical = "+441134960123";
    for (const raw of ["+44 (0)113 496 0123", "+44(0)1134960123", "+44 0113 496 0123", "0044 (0)113 496 0123", "44 (0)113 496 0123", "+44113 496 0123", "0113 496 0123"]) {
      expect(normalizePhone(raw), raw).toBe(canonical);
    }
    expect(normalizePhone("+44 (0)7700 900123")).toBe("+447700900123");
    expect(normalizePhone("+33 (0)6 12 34 56 78")).toBe("+330612345678"); // only the UK form is changed
  });
  it("rejects unreadable numbers", () => {
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("call us")).toBeNull();
    expect(normalizePhone("555 1234", "US")).toBeNull();
  });
});

describe("email and postcode", () => {
  it("normalises valid emails and rejects bad ones", () => {
    expect(normalizeEmail("  Info@Salon.Example ")).toBe("info@salon.example");
    expect(normalizeEmail("not-an-email")).toBeNull();
  });
  it("suggests GENERIC_BUSINESS only for role addresses", () => {
    expect(suggestEmailKind("info@salon.example")).toBe("GENERIC_BUSINESS");
    expect(suggestEmailKind("bookings@salon.example")).toBe("GENERIC_BUSINESS");
    expect(suggestEmailKind("jane@salon.example")).toBe("UNKNOWN");
  });
  it("formats UK postcodes", () => {
    expect(normalizePostcode("m49zz")).toBe("M4 9ZZ");
    expect(normalizePostcode("SE15 9ZZ")).toBe("SE15 9ZZ");
    expect(normalizePostcode("")).toBeNull();
  });
});

describe("nameSimilarity", () => {
  it("is 1 for equal names and high for near-equal ones", () => {
    expect(nameSimilarity("copper comb", "copper comb")).toBe(1);
    expect(nameSimilarity("velvet and vine hair studio", "velvet and vine hair")).toBeGreaterThan(0.8);
  });
  it("is low for different names", () => {
    expect(nameSimilarity("copper comb", "lark beauty rooms")).toBeLessThan(0.3);
  });
});
