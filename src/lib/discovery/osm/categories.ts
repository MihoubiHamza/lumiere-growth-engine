// Maps OSM tags to our categories. Based on the OSM wiki (2026):
// - shop=hairdresser: hair salons; barbers are shop=hairdresser + hairdresser=barber
//   (older data uses male=yes instead).
// - shop=beauty: non-hair beauty businesses; beauty=* lists the services
//   (beauty=nails for nail salons). beauty=* can also sit on shop=hairdresser.
// - shop=nails and shop=barber are non-standard but used, so they are accepted
//   and the reason says so.
// - disused:/was: prefixes, disused=yes, and retail shops (shop=cosmetics) are skipped.
import type { BusinessCategory } from "@/generated/prisma/enums";

export interface Classification {
  category: BusinessCategory;
  reason: string;
}

function list(v: string | undefined): string[] {
  return (v ?? "").split(";").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function classifyOsmTags(tags: Record<string, string>): Classification | null {
  const shop = tags.shop?.trim().toLowerCase();
  if (!shop) return null; // includes disused:shop=…, was:shop=…
  if (tags.disused === "yes" || tags.abandoned === "yes") return null;

  if (shop === "hairdresser") {
    const hd = list(tags.hairdresser);
    if (hd.includes("barber")) return { category: "BARBER", reason: "shop=hairdresser + hairdresser=barber" };
    if (tags.male === "yes" && tags.female !== "yes" && !hd.includes("unisex")) {
      return { category: "BARBER", reason: "shop=hairdresser + male=yes (older barber tagging)" };
    }
    return { category: "HAIR_SALON", reason: "shop=hairdresser" };
  }
  if (shop === "barber") return { category: "BARBER", reason: "shop=barber (non-standard tag)" };
  if (shop === "beauty") {
    const b = list(tags.beauty);
    if (b.length > 0 && b.every((x) => x === "nails")) return { category: "NAIL_SALON", reason: "shop=beauty + beauty=nails" };
    return { category: "BEAUTY_SALON", reason: b.length ? `shop=beauty + beauty=${b.join(";")}` : "shop=beauty" };
  }
  if (shop === "nails") return { category: "NAIL_SALON", reason: "shop=nails (non-standard tag)" };
  return null;
}

/** The categories the Find Leads form offers (barbers are optional). */
export const DISCOVERY_CATEGORIES: { value: BusinessCategory; label: string; defaultOn: boolean }[] = [
  { value: "HAIR_SALON", label: "Hairdressers", defaultOn: true },
  { value: "BEAUTY_SALON", label: "Beauty salons", defaultOn: true },
  { value: "NAIL_SALON", label: "Nail salons", defaultOn: true },
  { value: "BARBER", label: "Barbershops (optional)", defaultOn: false },
];
