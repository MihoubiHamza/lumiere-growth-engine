// Where OSM elements come from.
// - FixtureOsmSource: bundled fictional data (always available).
// - PbfExtractSource: a Geofabrik .osm.pbf extract on this computer (needs the
//   real-data gate). Read in two streaming passes: pass 1 finds matching nodes and
//   ways; pass 2 collects the coordinates of the nodes those ways use, so each way
//   gets a centroid. Relations are skipped (rare for shops).
// No network access happens here. The public Overpass and Nominatim services are
// not used (see docs/data-sources/openstreetmap.md).
import fs from "node:fs";
import path from "node:path";
import { createOSMStream } from "osm-pbf-parser-node";
import { classifyOsmTags } from "./categories";
import type { OsmElement } from "../types";

export interface OsmSource {
  readonly label: string;
  elements(): AsyncIterable<OsmElement>;
}

export class FixtureOsmSource implements OsmSource {
  readonly label = "Fictional OSM fixture";
  constructor(private readonly items: OsmElement[]) {}
  async *elements() {
    for (const item of this.items) yield item;
  }
}

type RawItem = {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  refs?: number[];
  tags?: Record<string, string>;
  info?: { timestamp?: string | number };
};

function timestampOf(info: RawItem["info"]): string | undefined {
  if (!info?.timestamp) return undefined;
  const t = info.timestamp;
  return typeof t === "number" ? new Date(t * (t < 1e12 ? 1000 : 1)).toISOString() : String(t);
}

/** Directory where the owner places extract files (git-ignored). */
export const EXTRACT_DIR = path.join(process.cwd(), ".data", "osm");

export function listExtractFiles(dir = EXTRACT_DIR): string[] {
  if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) return [];
  return fs.readdirSync(/*turbopackIgnore: true*/ dir).filter((f) => f.endsWith(".osm.pbf")).sort();
}

/** Resolves a file name inside EXTRACT_DIR only (no path traversal). */
export function resolveExtractFile(name: string, dir = EXTRACT_DIR): string {
  const base = path.basename(name);
  if (base !== name || !base.endsWith(".osm.pbf")) throw new Error("Invalid extract file name.");
  const full = path.join(/*turbopackIgnore: true*/ dir, base);
  if (!fs.existsSync(/*turbopackIgnore: true*/ full)) throw new Error(`Extract file not found: ${base}`);
  return full;
}

export class PbfExtractSource implements OsmSource {
  readonly label: string;
  constructor(private readonly file: string) {
    this.label = `OSM extract ${path.basename(file)}`;
  }

  async *elements(): AsyncIterable<OsmElement> {
    const ways: { id: number; refs: number[]; tags: Record<string, string>; timestamp?: string }[] = [];
    const needed = new Set<number>();

    // Pass 1: matching nodes are yielded straight away; matching ways are kept.
    for await (const raw of createOSMStream(this.file, { withInfo: true }) as AsyncIterable<RawItem>) {
      if (!raw.tags || !raw.type || raw.id == null) continue;
      if (!classifyOsmTags(raw.tags)) continue;
      if (raw.type === "node") {
        yield { type: "node", id: raw.id, lat: raw.lat, lon: raw.lon, tags: raw.tags, timestamp: timestampOf(raw.info) };
      } else if (raw.type === "way" && raw.refs?.length) {
        ways.push({ id: raw.id, refs: raw.refs, tags: raw.tags, timestamp: timestampOf(raw.info) });
        for (const r of raw.refs) needed.add(r);
      }
    }
    if (ways.length === 0) return;

    // Pass 2: coordinates of the nodes used by matching ways.
    const coords = new Map<number, [number, number]>();
    for await (const raw of createOSMStream(this.file, { withTags: false, withInfo: false }) as AsyncIterable<RawItem>) {
      if (raw.type === "node" && raw.id != null && needed.has(raw.id) && raw.lat != null && raw.lon != null) {
        coords.set(raw.id, [raw.lat, raw.lon]);
      } else if (raw.type === "way") {
        break; // nodes come first in a sorted PBF
      }
    }
    for (const w of ways) {
      const pts = w.refs.map((r) => coords.get(r)).filter((p): p is [number, number] => Boolean(p));
      const lat = pts.length ? pts.reduce((s, p) => s + p[0], 0) / pts.length : undefined;
      const lon = pts.length ? pts.reduce((s, p) => s + p[1], 0) / pts.length : undefined;
      yield { type: "way", id: w.id, lat, lon, tags: w.tags, timestamp: w.timestamp };
    }
  }
}
