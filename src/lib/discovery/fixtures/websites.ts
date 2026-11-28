// FICTIONAL websites for the fictional OSM fixture, served by FixtureWebFetcher.
// No network access. Domains are .example; phones are Ofcom drama numbers.
import type { FetchKind, FetchResult, WebFetcher } from "../web/fetcher";

type Behaviour = "ok" | "timeout" | "too_large" | "not_html" | "server_error_once" | "redirect_private";

interface Site {
  robots?: string;
  behaviour?: Behaviour;
  /** The homepage redirects here (final URL). */
  homeRedirect?: string;
  pages: Record<string, string>;
}

const page = (title: string, body: string, head = "") =>
  `<!doctype html><html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;

export const FIXTURE_SITES: Record<string, Site> = {
  "ancoatshairloft.example": {
    robots: "User-agent: *\nDisallow: /admin\n",
    pages: {
      "/": page(
        "Ancoats Hair Loft | Hair salon in Manchester",
        `<nav><a href="/contact">Contact</a> <a href="/prices">Prices</a></nav>
         <h1>Ancoats Hair Loft</h1><p>Cut and finish, balayage, colour and blow-dry in Ancoats.</p>
         <a href="https://www.fresha.com/book-now/ancoats-hair-loft-example">Book online</a>
         <a href="https://www.instagram.com/ancoatshairloft.example">Instagram</a>
         <footer>Ancoats Hair Loft Ltd. Registered in England and Wales No. 09000001.</footer>`,
        `<script type="application/ld+json">{"@context":"https://schema.org","@type":"HairSalon","name":"Ancoats Hair Loft","email":"info@ancoatshairloft.example","telephone":"0161 496 0301","address":{"@type":"PostalAddress","streetAddress":"12 Fictional Row","addressLocality":"Manchester","postalCode":"M4 9ZA"}}</script>`,
      ),
      "/contact": page("Contact", `<p>Call <a href="tel:01614960301">0161 496 0301</a> or email <a href="mailto:info@ancoatshairloft.example">info@ancoatshairloft.example</a>.</p>`),
      "/prices": page("Prices", `<ul><li>Restyle</li><li>Highlights</li><li>Keratin smoothing treatment</li><li>Gel polish</li></ul>`),
    },
  },
  "nqbarbers.example": {
    pages: {
      "/": page(
        "Northern Quarter Barbers",
        `<h1>Northern Quarter Barbers</h1><p>Skin fades, beard trims and hot towel shaves.</p>
         <a href="https://booksy.com/en-gb/000000_northern-quarter-barbers-example">Book on Booksy</a>
         <p>Email <a href="mailto:bookings@nqbarbers.example?subject=Booking">bookings@nqbarbers.example</a> or call 0161 496 0302.</p>
         <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>`,
      ),
    },
  },
  "polishednails.example": { robots: "User-agent: *\nDisallow: /\n", pages: { "/": page("Polished", "<p>Gel nails</p>") } },
  "glowandgo.example": {
    pages: {
      "/": page(
        "Glow & Go Beauty",
        `<h1>Glow &amp; Go Beauty</h1><p>Waxing, facials, manicures and pedicures.</p>
         <a href="/contact-us">Get in touch</a>
         <iframe src="https://widget.treatwell.co.uk/place/glow-and-go-example/"></iframe>`,
      ),
      "/contact-us": page(
        "Contact Glow & Go",
        `<address>40 Sample Street,<br>Manchester M15 9ZD</address>
         <p>General enquiries: <a href="mailto:hello@glowandgo.example">hello@glowandgo.example</a></p>
         <p>Priya (owner): priya@glowandgo.example</p>`,
      ),
    },
  },
  "deansgatehair.example": { behaviour: "timeout", pages: {} },
  "velvetvine.example": { pages: { "/": page("Velvet & Vine Hair Studio", `<p>Cuts, colour and balayage. Call 0161 496 0101.</p>`) } },
  "chorltonbeauty.example": { behaviour: "too_large", pages: {} },
  "didsburyblowdry.example": {
    behaviour: "server_error_once",
    pages: {
      "/": page(
        "Didsbury Blow Dry Bar",
        `<p>Blow-dries and updos for every occasion.</p><a href="https://didsbury-blow-dry-example.phorest.me/book">Book now</a>
         <p>hello@didsburyblowdry.example · 0161 496 0311</p>`,
      ),
    },
  },
  "spinningfieldsnails.example": { behaviour: "not_html", pages: {} },
  "levenshulmelashes.example": {
    pages: {
      "/": page(
        "Levenshulme Lashes",
        `<p>Lash lifts, eyelash extensions and brow lamination.</p><p>Phone: 0161 496 0316</p>
         <a href="https://levenshulmelashes-example.setmore.com">Book an appointment</a>`,
      ),
    },
  },
  "rusholmehair.example": {
    homeRedirect: "https://www.rusholmehair.example/home",
    pages: {
      "/home": page(
        "Rusholme Hair & Beauty",
        `<p>Braids, colour, manicures and threading.</p><p>Email us: hello@rusholmehair.example</p>
         <a href="https://book.squareup.com/appointments/rusholme-example">Book</a>`,
      ),
    },
  },
  "castlefieldcolour.example": {
    pages: {
      "/": page("Castlefield Colour Bar", `<p>Colour and toning specialists.</p><footer>Company number: 09000023</footer>`),
    },
  },
  "whalleyrange.example": { behaviour: "redirect_private", pages: {} },
};

/** Serves FIXTURE_SITES. Keeps per-site counters so "fail once" behaviours work across retries. */
export class FixtureWebFetcher implements WebFetcher {
  private readonly calls = new Map<string, number>();

  async fetch(rawUrl: string, kind: FetchKind): Promise<FetchResult> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { ok: false, url: rawUrl, reason: "invalid_url", transient: false };
    }
    const host = url.hostname.replace(/^www\./, "");
    const site = FIXTURE_SITES[host];
    if (!site) return { ok: false, url: rawUrl, reason: "network", transient: true, detail: `Unknown fixture host ${host}` };

    if (kind === "robots") {
      if (!site.robots) return { ok: false, url: rawUrl, reason: "http_error", status: 404, transient: false };
      return { ok: true, url: rawUrl, finalUrl: rawUrl, status: 200, contentType: "text/plain", body: site.robots };
    }

    const n = (this.calls.get(host) ?? 0) + 1;
    this.calls.set(host, n);
    switch (site.behaviour) {
      case "timeout":
        return { ok: false, url: rawUrl, reason: "timeout", transient: true };
      case "too_large":
        return { ok: false, url: rawUrl, reason: "too_large", transient: false, detail: "more than 1500000 bytes" };
      case "not_html":
        return { ok: false, url: rawUrl, reason: "not_html", transient: false, detail: "application/pdf" };
      case "redirect_private":
        return { ok: false, url: rawUrl, reason: "blocked_private_address", transient: false, detail: "redirect to 127.0.0.1" };
      case "server_error_once":
        if (n === 1) return { ok: false, url: rawUrl, reason: "http_error", status: 503, transient: true };
        break;
    }
    let path = url.pathname || "/";
    let finalUrl = url.toString();
    if (path === "/" && site.homeRedirect) {
      finalUrl = site.homeRedirect;
      path = new URL(site.homeRedirect).pathname;
    }
    const body = site.pages[path];
    if (!body) return { ok: false, url: rawUrl, reason: "http_error", status: 404, transient: false };
    return { ok: true, url: rawUrl, finalUrl, status: 200, contentType: "text/html; charset=utf-8", body };
  }
}
