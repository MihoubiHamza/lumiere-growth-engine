// The website fetcher interface and the real HTTP implementation.
// Safety limits: http/https only, public IP addresses only (no private
// networks), at most 3 redirects, a total timeout, a byte limit enforced while
// streaming, HTML only (or plain text for robots.txt), no cookies, no login, and
// no JavaScript execution. Images, scripts and stylesheets are never downloaded.
import dns from "node:dns";
import net from "node:net";
import ipaddr from "ipaddr.js";
import { BOT_TOKEN } from "./robots";

export type FetchFailureReason =
  | "invalid_url"
  | "blocked_private_address"
  | "timeout"
  | "too_large"
  | "not_html"
  | "http_error"
  | "too_many_redirects"
  | "network";

export type FetchResult =
  | { ok: true; url: string; finalUrl: string; status: number; contentType: string; body: string }
  | { ok: false; url: string; reason: FetchFailureReason; transient: boolean; status?: number; detail?: string };

export type FetchKind = "html" | "robots";

export interface WebFetcher {
  fetch(url: string, kind: FetchKind): Promise<FetchResult>;
}

export const USER_AGENT = `Mozilla/5.0 (compatible; ${BOT_TOKEN}/0.2; business lead research, low rate, respects robots.txt)`;

export interface HttpFetcherOptions {
  timeoutMs?: number;
  maxBytes?: number;
  robotsMaxBytes?: number;
  maxRedirects?: number;
  /** Tests only: allows 127.0.0.1 and non-standard ports for a local test server. */
  allowPrivateHosts?: boolean;
  lookup?: (host: string) => Promise<string[]>;
}

async function defaultLookup(host: string): Promise<string[]> {
  const res = await dns.promises.lookup(host, { all: true, verbatim: true });
  return res.map((r) => r.address);
}

export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  let ip = ipaddr.parse(address);
  if (ip.kind() === "ipv6" && (ip as ipaddr.IPv6).isIPv4MappedAddress()) ip = (ip as ipaddr.IPv6).toIPv4Address();
  return ip.range() === "unicast";
}

export class HttpWebFetcher implements WebFetcher {
  private readonly o: Required<Omit<HttpFetcherOptions, "lookup">> & { lookup: (h: string) => Promise<string[]> };

  constructor(opts: HttpFetcherOptions = {}) {
    this.o = {
      timeoutMs: opts.timeoutMs ?? 10_000,
      maxBytes: opts.maxBytes ?? 1_500_000,
      robotsMaxBytes: opts.robotsMaxBytes ?? 200_000,
      maxRedirects: opts.maxRedirects ?? 3,
      allowPrivateHosts: opts.allowPrivateHosts ?? false,
      lookup: opts.lookup ?? defaultLookup,
    };
  }

  private async checkUrl(raw: string): Promise<{ url: URL } | { error: FetchFailureReason; detail: string }> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { error: "invalid_url", detail: "Not a URL" };
    }
    if (!["http:", "https:"].includes(url.protocol)) return { error: "invalid_url", detail: `Scheme ${url.protocol} not allowed` };
    if (url.username || url.password) return { error: "invalid_url", detail: "Credentials in URL" };
    if (this.o.allowPrivateHosts) return { url };
    if (url.port && !["80", "443"].includes(url.port)) return { error: "invalid_url", detail: `Port ${url.port} not allowed` };
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let addresses: string[];
    try {
      addresses = net.isIP(host) ? [host] : await this.o.lookup(host);
    } catch {
      return { error: "network", detail: `Could not resolve ${host}` };
    }
    if (addresses.length === 0) return { error: "network", detail: `No address for ${host}` };
    if (!addresses.every(isPublicAddress)) return { error: "blocked_private_address", detail: `${host} resolves to a private or reserved address` };
    return { url };
  }

  async fetch(rawUrl: string, kind: FetchKind): Promise<FetchResult> {
    const maxBytes = kind === "robots" ? this.o.robotsMaxBytes : this.o.maxBytes;
    const deadline = AbortSignal.timeout(this.o.timeoutMs);
    let current = rawUrl;
    try {
      for (let hop = 0; hop <= this.o.maxRedirects; hop++) {
        const checked = await this.checkUrl(current);
        if ("error" in checked) {
          return { ok: false, url: rawUrl, reason: checked.error, transient: checked.error === "network", detail: checked.detail };
        }
        const res = await fetch(checked.url, {
          redirect: "manual",
          signal: deadline,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: kind === "robots" ? "text/plain" : "text/html,application/xhtml+xml",
            "Accept-Language": "en-GB,en;q=0.8",
          },
        });
        if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
          await res.body?.cancel();
          current = new URL(res.headers.get("location") as string, checked.url).toString();
          continue;
        }
        if (res.status >= 400) {
          await res.body?.cancel();
          return { ok: false, url: rawUrl, reason: "http_error", status: res.status, transient: res.status === 429 || res.status >= 500 };
        }
        const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
        const okType =
          kind === "robots" ? contentType === "" || contentType.startsWith("text/plain") : /text\/html|application\/xhtml\+xml/.test(contentType);
        if (!okType) {
          await res.body?.cancel();
          return { ok: false, url: rawUrl, reason: "not_html", transient: false, detail: contentType || "no content type" };
        }
        const declared = Number(res.headers.get("content-length") ?? "0");
        if (declared > maxBytes) {
          await res.body?.cancel();
          return { ok: false, url: rawUrl, reason: "too_large", transient: false, detail: `${declared} bytes declared` };
        }
        const reader = res.body?.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        if (reader) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
              await reader.cancel();
              return { ok: false, url: rawUrl, reason: "too_large", transient: false, detail: `more than ${maxBytes} bytes` };
            }
            chunks.push(value);
          }
        }
        const body = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
        return { ok: true, url: rawUrl, finalUrl: checked.url.toString(), status: res.status, contentType, body };
      }
      return { ok: false, url: rawUrl, reason: "too_many_redirects", transient: false };
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "TimeoutError" || name === "AbortError") return { ok: false, url: rawUrl, reason: "timeout", transient: true };
      return { ok: false, url: rawUrl, reason: "network", transient: true, detail: (err as Error).message?.slice(0, 200) };
    }
  }
}
