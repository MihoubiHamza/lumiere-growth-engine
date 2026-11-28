// robots.txt parsing and matching (RFC 9309 subset: user-agent groups,
// allow/disallow with * and $, longest match wins, allow wins ties, plus the
// non-standard Crawl-delay which we honour).

export const BOT_TOKEN = "LumiereGrowthBot";

interface Rule {
  allow: boolean;
  pattern: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
  crawlDelay?: number;
}

export interface RobotsPolicy {
  /** true = everything allowed; false = everything disallowed; otherwise parsed rules */
  isAllowed(path: string): boolean;
  crawlDelaySeconds: number | null;
  summary: string;
}

export function parseRobots(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (key === "disallow" && value === "") continue; // empty disallow = allow all
      current.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return groups;
}

function patternToRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

export function policyFromText(text: string, token = BOT_TOKEN): RobotsPolicy {
  const groups = parseRobots(text);
  const t = token.toLowerCase();
  let chosen = groups.filter((g) => g.agents.some((a) => a !== "*" && t.includes(a)));
  if (chosen.length === 0) chosen = groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.crawlDelay).filter((d): d is number => d != null);
  const compiled = rules.map((r) => ({ ...r, re: patternToRegex(r.pattern), len: r.pattern.replace(/\$$/, "").length }));
  return {
    isAllowed(path: string) {
      let best: { allow: boolean; len: number } | null = null;
      for (const r of compiled) {
        if (!r.re.test(path)) continue;
        if (!best || r.len > best.len || (r.len === best.len && r.allow)) best = { allow: r.allow, len: r.len };
      }
      return best ? best.allow : true;
    },
    crawlDelaySeconds: delays.length ? Math.max(...delays) : null,
    summary: chosen.length ? `${rules.length} rule(s) for ${chosen.flatMap((g) => g.agents).join(", ")}` : "no rules for us",
  };
}

export const ALLOW_ALL: RobotsPolicy = { isAllowed: () => true, crawlDelaySeconds: null, summary: "no robots.txt (allowed)" };
export const DISALLOW_ALL = (why: string): RobotsPolicy => ({ isAllowed: () => false, crawlDelaySeconds: null, summary: why });
