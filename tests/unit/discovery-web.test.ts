import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { policyFromText } from "@/lib/discovery/web/robots";
import { HttpWebFetcher, isPublicAddress, type FetchResult, type WebFetcher } from "@/lib/discovery/web/fetcher";
import { enrichWebsite, PoliteScheduler, RobotsCache } from "@/lib/discovery/web/enrich";
import { FixtureWebFetcher } from "@/lib/discovery/fixtures/websites";

describe("robots.txt", () => {
  it("uses our group when present, else *", () => {
    const p = policyFromText("User-agent: *\nDisallow: /\n\nUser-agent: LumiereGrowthBot\nDisallow: /private\n");
    expect(p.isAllowed("/")).toBe(true);
    expect(p.isAllowed("/private/x")).toBe(false);
    expect(policyFromText("User-agent: *\nDisallow: /\n").isAllowed("/anything")).toBe(false);
  });
  it("applies longest match, allow on ties, wildcards and $", () => {
    const p = policyFromText("User-agent: *\nDisallow: /shop\nAllow: /shop/contact\nDisallow: /*.pdf$\nDisallow:\n");
    expect(p.isAllowed("/shop/cart")).toBe(false);
    expect(p.isAllowed("/shop/contact")).toBe(true);
    expect(p.isAllowed("/menu.pdf")).toBe(false);
    expect(p.isAllowed("/menu.pdf?x=1")).toBe(true);
    expect(policyFromText("User-agent: *\nDisallow: /a\nAllow: /a\n").isAllowed("/a")).toBe(true);
  });
  it("reads Crawl-delay and ignores comments", () => {
    const p = policyFromText("# hi\nUser-agent: * # all\nCrawl-delay: 5\nDisallow: /x # no\n");
    expect(p.crawlDelaySeconds).toBe(5);
    expect(p.isAllowed("/x")).toBe(false);
  });
});

describe("public address check", () => {
  it.each(["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "169.254.169.254", "0.0.0.0", "::1", "fc00::1", "::ffff:127.0.0.1", "192.0.2.1", "not-an-ip"])(
    "%s is not public",
    (ip) => expect(isPublicAddress(ip)).toBe(false),
  );
  it.each(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"])("%s is public", (ip) => expect(isPublicAddress(ip)).toBe(true));
});

describe("HttpWebFetcher against a local test server", () => {
  let server: http.Server;
  let base: string;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const u = req.url ?? "/";
      if (u === "/ok") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<h1>Hello £</h1>");
      if (u === "/redirect") return res.writeHead(302, { Location: "/ok" }).end();
      if (u === "/loop") return res.writeHead(302, { Location: "/loop" }).end();
      if (u === "/slow") return; // never answers
      if (u === "/big") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.write("x".repeat(5000));
        return res.end("y".repeat(5000));
      }
      if (u === "/declared") return res.writeHead(200, { "Content-Type": "text/html", "Content-Length": "999999" }).end("x");
      if (u === "/pdf") return res.writeHead(200, { "Content-Type": "application/pdf" }).end("%PDF");
      if (u === "/missing") return res.writeHead(404, { "Content-Type": "text/html" }).end();
      if (u === "/down") return res.writeHead(503, { "Content-Type": "text/html" }).end();
      if (u === "/robots.txt") return res.writeHead(200, { "Content-Type": "text/plain" }).end("User-agent: *\nDisallow: /secret\n");
      if (u === "/ua") return res.writeHead(200, { "Content-Type": "text/html" }).end(String(req.headers["user-agent"]));
      res.writeHead(500).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const fetcher = () => new HttpWebFetcher({ allowPrivateHosts: true, timeoutMs: 400, maxBytes: 8000 });

  it("fetches HTML and identifies itself", async () => {
    const r = await fetcher().fetch(`${base}/ok`, "html");
    expect(r).toMatchObject({ ok: true, status: 200, body: "<h1>Hello £</h1>" });
    const ua = (await fetcher().fetch(`${base}/ua`, "html")) as Extract<FetchResult, { ok: true }>;
    expect(ua.body).toContain("LumiereGrowthBot");
  });
  it("follows a redirect and reports the final URL", async () => {
    const r = await fetcher().fetch(`${base}/redirect`, "html");
    expect(r.ok && r.finalUrl).toBe(`${base}/ok`);
  });
  it("stops redirect loops", async () => {
    expect(await fetcher().fetch(`${base}/loop`, "html")).toMatchObject({ ok: false, reason: "too_many_redirects", transient: false });
  });
  it("times out (temporary failure)", async () => {
    expect(await fetcher().fetch(`${base}/slow`, "html")).toMatchObject({ ok: false, reason: "timeout", transient: true });
  });
  it("stops reading oversized pages, declared or streamed", async () => {
    expect(await fetcher().fetch(`${base}/big`, "html")).toMatchObject({ ok: false, reason: "too_large", transient: false });
    expect(await fetcher().fetch(`${base}/declared`, "html")).toMatchObject({ ok: false, reason: "too_large" });
  });
  it("refuses non-HTML", async () => {
    expect(await fetcher().fetch(`${base}/pdf`, "html")).toMatchObject({ ok: false, reason: "not_html", transient: false });
  });
  it("marks 404 permanent and 503 temporary", async () => {
    expect(await fetcher().fetch(`${base}/missing`, "html")).toMatchObject({ ok: false, reason: "http_error", status: 404, transient: false });
    expect(await fetcher().fetch(`${base}/down`, "html")).toMatchObject({ ok: false, reason: "http_error", status: 503, transient: true });
  });
  it("accepts plain text for robots.txt", async () => {
    expect(await fetcher().fetch(`${base}/robots.txt`, "robots")).toMatchObject({ ok: true, body: expect.stringContaining("Disallow") });
  });

  it("blocks private addresses, odd ports, credentials and other schemes in normal mode", async () => {
    const strict = new HttpWebFetcher({ timeoutMs: 400 });
    expect(await strict.fetch(`${base}/ok`, "html")).toMatchObject({ ok: false, reason: "invalid_url" }); // non-standard port
    expect(await strict.fetch("http://127.0.0.1/ok", "html")).toMatchObject({ ok: false, reason: "blocked_private_address" });
    expect(await strict.fetch("http://user:pw@salon.example/", "html")).toMatchObject({ ok: false, reason: "invalid_url" });
    expect(await strict.fetch("ftp://salon.example/", "html")).toMatchObject({ ok: false, reason: "invalid_url" });
    const rebinding = new HttpWebFetcher({ lookup: async () => ["10.1.2.3"] });
    expect(await rebinding.fetch("https://looks-public.example/", "html")).toMatchObject({ ok: false, reason: "blocked_private_address" });
  });
});

describe("website enrichment (fictional sites, no network)", () => {
  const instant = () => {
    const waits: number[] = [];
    return { waits, polite: new PoliteScheduler(async (ms) => void waits.push(ms), () => 0) };
  };
  const deps = (fetcher: WebFetcher = new FixtureWebFetcher()) => {
    const { waits, polite } = instant();
    return { waits, d: { fetcher, robots: new RobotsCache(fetcher), polite, now: () => new Date("2026-11-28T12:00:00Z") } };
  };

  it("reads up to three pages and records where each value came from", async () => {
    const { d, waits } = deps();
    const r = await enrichWebsite("https://www.ancoatshairloft.example/", d);
    expect(r).toMatchObject({ status: "DONE", pagesFetched: 3, bookingPlatform: "Fresha", companyNumber: "09000001" });
    expect(r.emails).toEqual([{ value: "info@ancoatshairloft.example", sourceUrl: "https://www.ancoatshairloft.example/" }]);
    expect(r.fields.email.map((e) => e.sourceUrl)).toEqual(["https://www.ancoatshairloft.example/", "https://www.ancoatshairloft.example/contact"]);
    expect(r.fields.services.some((s) => s.sourceUrl.endsWith("/prices"))).toBe(true);
    expect(r.fields.email[0].capturedAt).toBe("2026-11-28T12:00:00.000Z");
    expect(waits.every((w) => w >= 2000)).toBe(true); // polite gap between pages of the same site
  });

  it("respects robots.txt", async () => {
    const { d } = deps();
    expect(await enrichWebsite("https://polishednails.example/", d)).toMatchObject({ status: "BLOCKED_BY_ROBOTS", pagesFetched: 0, transient: false });
  });

  it("reports timeouts as temporary and oversized/non-HTML/private redirects as permanent", async () => {
    const { d } = deps();
    expect(await enrichWebsite("https://deansgatehair.example/", d)).toMatchObject({ status: "FAILED", transient: true });
    expect(await enrichWebsite("https://chorltonbeauty.example/", d)).toMatchObject({ status: "FAILED", transient: false, error: expect.stringContaining("too large") });
    expect(await enrichWebsite("https://spinningfieldsnails.example/", d)).toMatchObject({ status: "FAILED", transient: false });
    expect(await enrichWebsite("https://whalleyrange.example/", d)).toMatchObject({ status: "FAILED", error: expect.stringContaining("private") });
  });

  it("succeeds on a second try after a temporary 503", async () => {
    const { d } = deps();
    expect(await enrichWebsite("https://didsburyblowdry.example/", d)).toMatchObject({ status: "FAILED", transient: true });
    expect(await enrichWebsite("https://didsburyblowdry.example/", d)).toMatchObject({ status: "DONE", bookingPlatform: "Phorest" });
  });

  it("follows the homepage redirect and extracts plain-text email", async () => {
    const { d } = deps();
    const r = await enrichWebsite("https://rusholmehair.example/", d);
    expect(r.finalUrl).toBe("https://www.rusholmehair.example/home");
    expect(r.emails[0].value).toBe("hello@rusholmehair.example");
    expect(r.bookingPlatform).toBe("Square Appointments");
  });

  it("treats robots.txt server errors as 'do not fetch, retry later'", async () => {
    const flaky: WebFetcher = {
      fetch: async (url, kind) =>
        kind === "robots" ? { ok: false, url, reason: "http_error", status: 500, transient: true } : { ok: true, url, finalUrl: url, status: 200, contentType: "text/html", body: "<p>x</p>" },
    };
    const { d } = deps(flaky);
    expect(await enrichWebsite("https://flaky.example/", d)).toMatchObject({ status: "FAILED", transient: true, pagesFetched: 0 });
  });

  it("marks a site with an unreadable extra page as partial", async () => {
    const partial: WebFetcher = {
      fetch: async (url, kind) => {
        if (kind === "robots") return { ok: false, url, reason: "http_error", status: 404, transient: false };
        if (url.endsWith("/contact")) return { ok: false, url, reason: "http_error", status: 500, transient: true };
        return { ok: true, url, finalUrl: url, status: 200, contentType: "text/html", body: '<a href="/contact">Contact</a><p>info@p.example</p>' };
      },
    };
    const { d } = deps(partial);
    const r = await enrichWebsite("https://p.example/", d);
    expect(r).toMatchObject({ status: "PARTIAL", pagesFetched: 1 });
    expect(r.error).toMatch(/\/contact/);
  });
});
