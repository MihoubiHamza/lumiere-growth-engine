// Turns one OSM element into a candidate draft. Only values present in the tags
// are used; missing data stays missing and is listed for review.
import type { BusinessCategory, ContactKind } from "@/generated/prisma/enums";
import { CATEGORY_LABEL } from "@/lib/leads/constants";
import {
  domainOf,
  isSharedPlatformDomain,
  normalizeEmail,
  normalizePhone,
  normalizePostcode,
  normalizeUrl,
  suggestEmailKind,
} from "@/lib/leads/normalize";
import { OSM_BEAUTY_SERVICES } from "@/lib/leads/services-vocab";
import { classifyOsmTags } from "./categories";
import { addField, osmUrl, type FieldMap, type OsmElement } from "../types";

export const OUTDATED_AFTER_YEARS = 3;

export interface CandidateDraft {
  sourceRef: string;
  sourceUrl: string;
  sourceLastEdited: Date | null;
  rawTags: Record<string, string>;
  name: string;
  category: BusinessCategory;
  categoryReason: string;
  websiteUrl: string | null;
  websiteDomain: string | null;
  phone: string | null;
  email: string | null;
  emailKind: ContactKind;
  addressLine: string | null;
  city: string | null;
  postcode: string | null;
  lat: number | null;
  lon: number | null;
  services: string[];
  socialLinks: string[];
  bookingUrl: string | null;
  fields: FieldMap;
  reviewReasons: string[];
}

const first = (tags: Record<string, string>, keys: string[]) => {
  for (const k of keys) if (tags[k]?.trim()) return { key: k, value: tags[k].trim() };
  return null;
};

export function parseOsmElement(el: OsmElement, now = new Date(), urlBase?: string): CandidateDraft | null {
  const cls = classifyOsmTags(el.tags);
  if (!cls) return null;
  const t = el.tags;
  const sourceUrl = osmUrl(el.type, el.id, urlBase);
  const capturedAt = now.toISOString();
  const fields: FieldMap = {};
  const reasons: string[] = [];
  const ev = (field: string, value: string, key: string) =>
    addField(fields, field, { value, sourceUrl, capturedAt, method: `osm:${key}` });

  // Name
  const nameTag = first(t, ["name", "brand"]);
  const name = nameTag?.value ?? `Unnamed ${CATEGORY_LABEL[cls.category].toLowerCase()} (${el.type}/${el.id})`;
  if (nameTag) ev("name", nameTag.value, nameTag.key);
  else reasons.push("No name in OpenStreetMap");

  // Website (a social or booking-platform URL is not the business's own website)
  let websiteUrl: string | null = null;
  const socialLinks: string[] = [];
  let bookingUrl: string | null = null;
  const site = first(t, ["website", "contact:website", "url"]);
  if (site) {
    const url = normalizeUrl(site.value);
    const domain = domainOf(url);
    if (url && domain && isSharedPlatformDomain(domain)) {
      if (/facebook|instagram|tiktok|linktr/.test(domain)) {
        socialLinks.push(url);
        ev("socialLinks", url, site.key);
      } else {
        bookingUrl = url;
        ev("bookingUrl", url, site.key);
      }
      reasons.push(`Website tag points to ${domain}, not the business's own site`);
    } else if (url) {
      websiteUrl = url;
      ev("websiteUrl", url, site.key);
    } else {
      reasons.push(`Website tag "${site.value}" is not a valid URL`);
    }
  }
  for (const key of ["contact:facebook", "contact:instagram", "facebook", "instagram"]) {
    const url = t[key] ? normalizeUrl(t[key]) : null;
    if (url && !socialLinks.includes(url)) {
      socialLinks.push(url);
      ev("socialLinks", url, key);
    }
  }

  // Phone and email (a tag may list several values separated by ";")
  let phone: string | null = null;
  const phoneTag = first(t, ["phone", "contact:phone", "contact:mobile"]);
  if (phoneTag) {
    for (const part of phoneTag.value.split(";")) {
      const p = normalizePhone(part, "GB");
      if (p) {
        phone = p;
        ev("phone", p, phoneTag.key);
        break;
      }
    }
    if (!phone) reasons.push(`Phone tag "${phoneTag.value}" could not be read`);
  }
  let email: string | null = null;
  const emailTag = first(t, ["email", "contact:email"]);
  if (emailTag) {
    email = normalizeEmail(emailTag.value.split(";")[0]);
    if (email) ev("email", email, emailTag.key);
    else reasons.push(`Email tag "${emailTag.value}" is not a valid address`);
  }

  // Address
  const street = [t["addr:unit"], t["addr:housenumber"] ?? t["addr:housename"], t["addr:street"]].filter(Boolean).join(" ").trim();
  const addressLine = street || null;
  if (addressLine) ev("addressLine", addressLine, "addr:*");
  const cityTag = first(t, ["addr:city", "addr:town", "addr:village"]);
  const city = cityTag?.value ?? null;
  if (cityTag) ev("city", cityTag.value, cityTag.key);
  const postcode = normalizePostcode(t["addr:postcode"]);
  if (postcode) ev("postcode", postcode, "addr:postcode");
  if (!addressLine && !postcode) reasons.push("No street address or postcode in OpenStreetMap");

  // Services named in the tags
  const services: string[] = [];
  for (const b of (t.beauty ?? "").split(";").map((s) => s.trim())) {
    const label = OSM_BEAUTY_SERVICES[b];
    if (label && !services.includes(label)) services.push(label);
  }
  if (cls.category === "BARBER" && !services.includes("Barbering")) services.push("Barbering");
  for (const s of services) ev("services", s, "beauty/hairdresser");

  // Age of the OSM record
  const lastEdited = el.timestamp ? new Date(el.timestamp) : null;
  if (lastEdited && !Number.isNaN(lastEdited.getTime())) {
    const ageYears = (now.getTime() - lastEdited.getTime()) / (365.25 * 86_400_000);
    if (ageYears > OUTDATED_AFTER_YEARS) {
      reasons.push(`OpenStreetMap record last edited ${lastEdited.toISOString().slice(0, 10)}: it may be out of date`);
    }
  }
  if (t["brand:wikidata"] || t.brand) reasons.push(`Tagged with a brand (${t.brand ?? t["brand:wikidata"]}): may be a chain`);
  if (!websiteUrl && !phone && !email) reasons.push("No website, phone or email in OpenStreetMap");

  return {
    sourceRef: `${el.type}/${el.id}`,
    sourceUrl,
    sourceLastEdited: lastEdited && !Number.isNaN(lastEdited.getTime()) ? lastEdited : null,
    rawTags: t,
    name,
    category: cls.category,
    categoryReason: cls.reason,
    websiteUrl,
    websiteDomain: domainOf(websiteUrl),
    phone,
    email,
    emailKind: email ? suggestEmailKind(email) : "UNKNOWN",
    addressLine,
    city,
    postcode,
    lat: el.lat ?? null,
    lon: el.lon ?? null,
    services,
    socialLinks,
    bookingUrl,
    fields,
    reviewReasons: reasons,
  };
}

/** Independence suggested by OSM tags (brand → chain); otherwise unknown. */
export function independenceFromTags(tags: Record<string, string>): "CHAIN" | "UNKNOWN" {
  return tags["brand:wikidata"] ? "CHAIN" : "UNKNOWN";
}
