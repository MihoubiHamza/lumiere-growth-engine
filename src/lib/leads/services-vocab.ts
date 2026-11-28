// Appointment-based salon services, used to recognise services on websites and
// in OSM tags, and by the scorer. A service is only recorded when its words
// appear in the source; nothing is inferred.
export interface ServiceTerm {
  label: string;
  pattern: RegExp;
}

export const SERVICE_TERMS: ServiceTerm[] = [
  { label: "Haircuts", pattern: /\b(hair ?cuts?|cut (and|&) (finish|style|blow[- ]?dry)|restyles?|ladies'? cuts?|men'?s cuts?|kids'? cuts?)\b/i },
  { label: "Colour", pattern: /\b(colou?rs?|colou?ring|tints?|root touch[- ]?up|toner|toning)\b/i },
  { label: "Balayage", pattern: /\bbalayage\b/i },
  { label: "Highlights", pattern: /\b(highlights|lowlights|foils)\b/i },
  { label: "Blow-dry", pattern: /\bblow[- ]?dr(y|ies)\b/i },
  { label: "Styling", pattern: /\b(updos?|occasion hair|hair styling|bridal hair)\b/i },
  { label: "Perms", pattern: /\bperms?\b/i },
  { label: "Keratin", pattern: /\b(keratin|brazilian blow[- ]?dry|smoothing treatment)\b/i },
  { label: "Extensions", pattern: /\bextensions?\b/i },
  { label: "Braids", pattern: /\b(braids?|cornrows?|locs|dreadlocks)\b/i },
  { label: "Barbering", pattern: /\b(skin fades?|fades?|beard trims?|beard shap(e|ing)|hot towel shaves?|wet shaves?)\b/i },
  { label: "Nails", pattern: /\b(manicures?|pedicures?|gel nails?|gel polish|acrylics?|nail art|shellac|biab)\b/i },
  { label: "Lashes", pattern: /\b(lash(es)? (lift|extensions?)|eyelash(es)?)\b/i },
  { label: "Brows", pattern: /\b(brow (lamination|tint|shape|wax)|eyebrows?|threading)\b/i },
  { label: "Waxing", pattern: /\bwax(ing)?\b/i },
  { label: "Facials", pattern: /\b(facials?|skin ?care treatments?|peels?|microdermabrasion)\b/i },
  { label: "Massage", pattern: /\bmassages?\b/i },
  { label: "Tanning", pattern: /\b(spray tans?|tanning)\b/i },
  { label: "Make-up", pattern: /\b(make[- ]?up|makeup) (application|artist|lessons?)\b/i },
];

/** Labels of every service term found in the text, in vocabulary order. */
export function findServices(text: string): string[] {
  return SERVICE_TERMS.filter((t) => t.pattern.test(text)).map((t) => t.label);
}

// OSM `beauty=*` values → service labels.
export const OSM_BEAUTY_SERVICES: Record<string, string> = {
  nails: "Nails",
  waxing: "Waxing",
  skin_care: "Facials",
  facial: "Facials",
  tanning: "Tanning",
  lashes: "Lashes",
  eyelash: "Lashes",
  brows: "Brows",
  eyebrow: "Brows",
  massage: "Massage",
  makeup: "Make-up",
  hair_removal: "Waxing",
};
