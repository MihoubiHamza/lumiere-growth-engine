import { describe, expect, it } from "vitest";
import { extractPage, normalizeCompanyNumber } from "@/lib/discovery/web/extract";
import { platformForUrl, BOOKING_PLATFORMS } from "@/lib/discovery/web/booking-platforms";
import { FIXTURE_SITES } from "@/lib/discovery/fixtures/websites";

const html = (body: string, head = "") => `<html><head>${head}</head><body>${body}</body></html>`;

describe("extractPage", () => {
  it("reads JSON-LD, booking platform, social links and the company number (fixture site)", () => {
    const r = extractPage(FIXTURE_SITES["ancoatshairloft.example"].pages["/"], "https://www.ancoatshairloft.example/");
    expect(r.name).toEqual({ value: "Ancoats Hair Loft", method: "json-ld" });
    expect(r.emails).toEqual([{ value: "info@ancoatshairloft.example", method: "json-ld" }]);
    expect(r.phones[0]).toEqual({ value: "+441614960301", method: "json-ld" });
    expect(r.addressLine?.value).toBe("12 Fictional Row");
    expect(r.postcode).toEqual({ value: "M4 9ZA", method: "json-ld" });
    expect(r.booking).toEqual({ platform: "Fresha", url: "https://www.fresha.com/book-now/ancoats-hair-loft-example" });
    expect(r.socialLinks).toEqual(["https://www.instagram.com/ancoatshairloft.example"]);
    expect(r.contactPageUrl).toBe("https://www.ancoatshairloft.example/contact");
    expect(r.servicesPageUrl).toBe("https://www.ancoatshairloft.example/prices");
    expect(r.companyNumber).toEqual({ value: "09000001", method: "text" });
    expect(r.legalName?.value).toBe("Ancoats Hair Loft Ltd");
    expect(r.services).toEqual(expect.arrayContaining(["Haircuts", "Colour", "Balayage", "Blow-dry"]));
  });

  it("reads mailto with a query string, tel links and ignores share links", () => {
    const r = extractPage(FIXTURE_SITES["nqbarbers.example"].pages["/"], "https://nqbarbers.example/");
    expect(r.emails.map((e) => e.value)).toEqual(["bookings@nqbarbers.example"]);
    expect(r.phones.map((p) => p.value)).toEqual(["+441614960302"]);
    expect(r.booking?.platform).toBe("Booksy");
    expect(r.socialLinks).toEqual([]);
    expect(r.services).toEqual(expect.arrayContaining(["Barbering"]));
  });

  it("finds booking widgets in iframes and every listed email, including a person's", () => {
    const home = extractPage(FIXTURE_SITES["glowandgo.example"].pages["/"], "https://glowandgo.example/");
    expect(home.booking?.platform).toBe("Treatwell");
    expect(home.contactPageUrl).toBe("https://glowandgo.example/contact-us");
    const contact = extractPage(FIXTURE_SITES["glowandgo.example"].pages["/contact-us"], "https://glowandgo.example/contact-us");
    expect(contact.emails.map((e) => e.value)).toEqual(["hello@glowandgo.example", "priya@glowandgo.example"]);
    expect(contact.addressLine?.value).toBe("40 Sample Street");
    expect(contact.postcode?.value).toBe("M15 9ZD");
  });

  it("never guesses: no email on the page means no email", () => {
    const r = extractPage(html("<h1>Salon</h1><p>Call us on 0161 496 0999</p>"), "https://salon.example/");
    expect(r.emails).toEqual([]);
    expect(r.phones.map((p) => p.value)).toEqual(["+441614960999"]);
  });

  it("ignores placeholder and image addresses", () => {
    const r = extractPage(html("<p>you@example.com name@domain.com logo@2x.png real@salon.example</p>"), "https://salon.example/");
    expect(r.emails.map((e) => e.value)).toEqual(["real@salon.example"]);
  });

  it("falls back to og:site_name then <title> for the name", () => {
    expect(extractPage(html("", '<meta property="og:site_name" content="OG Salon">'), "https://x.example/").name).toEqual({ value: "OG Salon", method: "og:site_name" });
    expect(extractPage(html("", "<title>Title Salon | Home</title>"), "https://x.example/").name).toEqual({ value: "Title Salon", method: "title" });
  });

  it("handles JSON-LD @graph and broken JSON", () => {
    const head =
      '<script type="application/ld+json">{ not json</script>' +
      '<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":["BeautySalon"],"name":"Graph Beauty","telephone":"+44 161 496 0888"}]}</script>';
    const r = extractPage(html("", head), "https://g.example/");
    expect(r.name?.value).toBe("Graph Beauty");
    expect(r.phones[0].value).toBe("+441614960888");
  });

  it("reads company numbers in several formats", () => {
    expect(extractPage(html("Company No: 1234567"), "https://a.example/").companyNumber?.value).toBe("01234567");
    expect(extractPage(html("Registered in Scotland No. SC123456"), "https://a.example/").companyNumber?.value).toBe("SC123456");
    expect(extractPage(html("Company number: 09000023"), "https://a.example/").companyNumber?.value).toBe("09000023");
    expect(extractPage(html("Call 0161 496 0101"), "https://a.example/").companyNumber).toBeNull();
    expect(normalizeCompanyNumber("12")).toBeNull();
  });
});

describe("booking platforms", () => {
  it.each([
    ["https://www.fresha.com/a", "Fresha"],
    ["https://widget.treatwell.co.uk/x", "Treatwell"],
    ["https://booksy.com/en-gb/1", "Booksy"],
    ["https://salon.phorest.me/book", "Phorest"],
    ["https://bookings.gettimely.com/x", "Timely"],
    ["https://x.setmore.com", "Setmore"],
    ["https://book.squareup.com/appointments/x", "Square Appointments"],
    ["https://app.acuityscheduling.com/x", "Acuity Scheduling"],
  ])("%s → %s", (url, name) => {
    expect(platformForUrl(url)?.name).toBe(name);
  });
  it("does not match look-alike hosts", () => {
    expect(platformForUrl("https://notfresha.com/x")).toBeNull();
    expect(platformForUrl("not a url")).toBeNull();
    expect(BOOKING_PLATFORMS.length).toBeGreaterThanOrEqual(15);
  });
});
