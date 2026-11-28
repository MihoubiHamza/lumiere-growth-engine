// Chooses the data providers for a job. Fixture jobs use only bundled
// fictional data and never touch the network. Real jobs (OSM extract, live
// websites, Companies House API) need the real-data gate open.
import { FIXTURE_OSM_ELEMENTS } from "./fixtures/osm-manchester";
import { FixtureWebFetcher } from "./fixtures/websites";
import { FixtureCompaniesHouseClient, HttpCompaniesHouseClient, type CompaniesHouseClient } from "./companies-house";
import { FixtureOsmSource, PbfExtractSource, resolveExtractFile, type OsmSource } from "./osm/sources";
import { HttpWebFetcher, type WebFetcher } from "./web/fetcher";
import { PoliteScheduler, RobotsCache } from "./web/enrich";

export interface ProviderSet {
  osm(job: { extractFile: string | null }): OsmSource;
  fetcher: WebFetcher;
  robots: RobotsCache;
  polite: PoliteScheduler;
  companiesHouse: CompaniesHouseClient | null;
}

/** Fictional providers. `sleep` lets tests skip the politeness delay. */
export function fixtureProviders(opts: { sleep?: (ms: number) => Promise<void> } = {}): ProviderSet {
  const fetcher = new FixtureWebFetcher();
  return {
    osm: () => new FixtureOsmSource(FIXTURE_OSM_ELEMENTS),
    fetcher,
    robots: new RobotsCache(fetcher),
    // Fictional sites aren't real servers: a short, visible delay is enough.
    polite: new PoliteScheduler(opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, Math.min(ms / 10, 300))))),
    companiesHouse: new FixtureCompaniesHouseClient(),
  };
}

/** Real providers. Only created for jobs that passed the real-data gate. */
export function realProviders(): ProviderSet {
  const fetcher = new HttpWebFetcher();
  const key = process.env.CH_API_KEY;
  return {
    osm: (job) => {
      if (!job.extractFile) throw new Error("This job has no extract file.");
      return new PbfExtractSource(resolveExtractFile(job.extractFile));
    },
    fetcher,
    robots: new RobotsCache(fetcher),
    polite: new PoliteScheduler(),
    companiesHouse: key ? new HttpCompaniesHouseClient(key) : null,
  };
}
