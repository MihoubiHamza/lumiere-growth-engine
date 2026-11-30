"use client";

import { useActionState, useState } from "react";
import { Input } from "@/components/ui/input";
import { Field, FormMessage, NativeSelect, SubmitButton, type ActionState } from "@/components/forms";
import { createJobAction } from "./actions";

type Category = { value: string; label: string; defaultOn: boolean };

export function JobForm({
  categories,
  cities,
  realOpen,
  extractFiles,
  hasChKey,
}: {
  categories: Category[];
  cities: string[];
  realOpen: boolean;
  extractFiles: string[];
  hasChKey: boolean;
}) {
  const [state, action] = useActionState<ActionState, FormData>(createJobAction, {});
  const v = (k: string, d = "") => state.values?.[k] ?? d;
  const fe = state.fieldErrors ?? {};
  const [mode, setMode] = useState(v("areaMode", "CITY_RADIUS"));
  const [source, setSource] = useState(v("source", "FIXTURE"));
  const chosen = state.values?.categories?.split(",");

  return (
    <form action={action} className="grid gap-4">
      <FormMessage state={state} />

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Data source</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="source" value="FIXTURE" checked={source === "FIXTURE"} onChange={() => setSource("FIXTURE")} className="mt-1 accent-primary" />
          <span>
            <span className="font-medium">Fictional demo data</span>
            <span className="block text-xs text-muted-foreground">Invented Manchester-area salons and websites. No network access.</span>
          </span>
        </label>
        <label className={`flex items-start gap-2 text-sm ${realOpen ? "" : "opacity-60"}`}>
          <input
            type="radio"
            name="source"
            value="OSM_EXTRACT"
            disabled={!realOpen}
            checked={source === "OSM_EXTRACT"}
            onChange={() => setSource("OSM_EXTRACT")}
            className="mt-1 accent-primary"
          />
          <span>
            <span className="font-medium">OpenStreetMap extract (real businesses)</span>
            <span className="block text-xs text-muted-foreground">
              {realOpen ? "Reads a Geofabrik .osm.pbf file from the .data/osm folder." : "Locked until real data is switched on (both safety keys, in Settings)."}
            </span>
          </span>
        </label>
        {source === "OSM_EXTRACT" ? (
          <Field label="Extract file" htmlFor="extractFile" error={fe.extractFile}>
            <NativeSelect id="extractFile" name="extractFile" defaultValue={v("extractFile")}>
              <option value="">Choose a file…</option>
              {extractFiles.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Search area" htmlFor="areaMode">
          <NativeSelect id="areaMode" name="areaMode" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="CITY_RADIUS">City + radius</option>
            <option value="POSTCODE_PREFIX">Postcode area or district</option>
            <option value="CITY_TAG">Town in the address</option>
          </NativeSelect>
        </Field>
        <Field
          label={mode === "POSTCODE_PREFIX" ? "Postcode area (e.g. M or M4)" : mode === "CITY_RADIUS" ? "City" : "Town or city"}
          htmlFor="area"
          error={fe.area}
          hint={mode === "CITY_RADIUS" ? "Radius search works for the UK cities in the built-in list." : undefined}
        >
          <Input id="area" name="area" list={mode === "CITY_RADIUS" ? "uk-cities" : undefined} defaultValue={v("area", "Manchester")} required maxLength={80} />
        </Field>
        <datalist id="uk-cities">
          {cities.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        {mode === "CITY_RADIUS" ? (
          <Field label="Radius" htmlFor="radiusKm" error={fe.radiusKm}>
            <NativeSelect id="radiusKm" name="radiusKm" defaultValue={v("radiusKm", "10")}>
              {[1, 2, 5, 10, 15, 25].map((r) => (
                <option key={r} value={r}>
                  {r} km
                </option>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        <Field label="Maximum results" htmlFor="maxResults" error={fe.maxResults} hint="1–500. Quality first: start small.">
          <Input id="maxResults" name="maxResults" type="number" min={1} max={500} defaultValue={v("maxResults", "50")} required />
        </Field>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Categories</legend>
        {fe.categories ? <p className="text-xs text-destructive">{fe.categories}</p> : null}
        <div className="grid gap-2 sm:grid-cols-2">
          {categories.map((c) => (
            <label key={c.value} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="categories" value={c.value} defaultChecked={chosen ? chosen.includes(c.value) : c.defaultOn} className="size-4 accent-primary" />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Enrichment</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="enrichWebsites" defaultChecked={state.values ? state.values.enrichWebsites === "on" : true} className="mt-0.5 size-4 accent-primary" />
          <span>
            Read each business&apos;s own website
            <span className="block text-xs text-muted-foreground">robots.txt respected, 2+ seconds between requests, at most 3 pages per site, 2 sites at a time.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="enrichCompaniesHouse" defaultChecked={state.values ? state.values.enrichCompaniesHouse === "on" : true} className="mt-0.5 size-4 accent-primary" />
          <span>
            Check Companies House
            <span className="block text-xs text-muted-foreground">
              Conservative: only a company number printed on the business&apos;s own website counts as a match.
              {source === "OSM_EXTRACT" && !hasChKey ? " Needs CH_API_KEY in .env for real jobs." : ""}
            </span>
          </span>
        </label>
      </fieldset>

      <div>
        <SubmitButton pendingText="Starting…">Start discovery</SubmitButton>
      </div>
    </form>
  );
}
