// Lead qualification: a transparent, rule-based score (not AI).
// Version 2 scores six commercial factors that add up to 100 and reports every
// factor, including those that scored 0. Legal status is NOT part of the score:
// commercial fit and legal eligibility are kept completely separate.
import { sha256Hex } from "@/lib/crypto";
import { findServices } from "@/lib/leads/services-vocab";

export interface ScoringInput {
  name: string;
  category: string;
  services: string[];
  bookingPlatform: string | null;
  websiteUrl: string | null;
  websiteStatus: string;
  independence: string;
  legalForm: string;
  legalStatus: string;
  addressLine?: string | null;
  city: string | null;
  postcode: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  hasContactPage?: boolean;
  hasSourceUrl: boolean;
}

export interface ScoreFactor {
  name: string;
  points: number;
  max: number;
  evidence: string;
}

export interface ScoringResult {
  score: number;
  factors: ScoreFactor[];
  explanation: string;
  painPoints: string[];
  valueProposition: string;
  outreachAngle: string;
  missingInfo: string[];
}

export interface LeadScorer {
  readonly name: string;
  readonly version: string;
  score(input: ScoringInput): Promise<ScoringResult>;
}

const CORE = new Set(["HAIR_SALON", "BARBER", "BEAUTY_SALON", "NAIL_SALON"]);
const EXTRA_APPOINTMENT_WORDS = /\b(cuts?|trims?|shaves?|treatments?|appointments?)\b/i;

export function isAppointmentService(s: string) {
  return findServices(s).length > 0 || EXTRA_APPOINTMENT_WORDS.test(s);
}

export class DeterministicScorer implements LeadScorer {
  readonly name = "rule-based";
  readonly version = "2";

  async score(i: ScoringInput): Promise<ScoringResult> {
    const factors: ScoreFactor[] = [];

    // 1. Category relevance (20)
    if (CORE.has(i.category)) factors.push({ name: "Category relevance", points: 20, max: 20, evidence: "Appointment-based salon (core market)" });
    else if (i.category === "SPA") factors.push({ name: "Category relevance", points: 15, max: 20, evidence: "Spa (appointment-based, adjacent market)" });
    else factors.push({ name: "Category relevance", points: 5, max: 20, evidence: "Other category" });

    // 2. Website availability (15)
    if (i.websiteStatus === "WORKING") factors.push({ name: "Website availability", points: 15, max: 15, evidence: "Website works" });
    else if (i.websiteUrl && i.websiteStatus === "UNKNOWN") factors.push({ name: "Website availability", points: 8, max: 15, evidence: "Website listed, not checked yet" });
    else if (i.websiteUrl && i.websiteStatus === "BROKEN") factors.push({ name: "Website availability", points: 3, max: 15, evidence: "Website listed but could not be loaded" });
    else factors.push({ name: "Website availability", points: 0, max: 15, evidence: "No website" });

    // 3. Public contact channels (20)
    const channels: string[] = [];
    let contactPts = 0;
    if (i.hasEmail) {
      contactPts += 10;
      channels.push("email (+10)");
    }
    if (i.hasPhone) {
      contactPts += 7;
      channels.push("phone (+7)");
    }
    if (i.hasContactPage) {
      contactPts += 3;
      channels.push("contact page (+3)");
    }
    factors.push({ name: "Public contact channels", points: contactPts, max: 20, evidence: channels.length ? channels.join(", ") : "No public email, phone or contact page" });

    // 4. Appointment-related services (15)
    const appt = i.services.filter(isAppointmentService);
    const apptPts = appt.length >= 3 ? 15 : appt.length >= 1 ? 8 : 0;
    factors.push({
      name: "Appointment-related services",
      points: apptPts,
      max: 15,
      evidence: appt.length ? `${appt.length} listed: ${appt.slice(0, 6).join(", ")}` : "No appointment services recorded",
    });

    // 5. Booking platform presence (15)
    factors.push(
      i.bookingPlatform
        ? { name: "Booking platform", points: 15, max: 15, evidence: `Takes bookings online (${i.bookingPlatform})` }
        : { name: "Booking platform", points: 0, max: 15, evidence: "None identified" },
    );

    // 6. Completeness (15)
    const checks: [string, boolean][] = [
      ["name", Boolean(i.name)],
      ["street address", Boolean(i.addressLine)],
      ["postcode", Boolean(i.postcode)],
      ["town/city", Boolean(i.city)],
      ["website", Boolean(i.websiteUrl)],
      ["email or phone", i.hasEmail || i.hasPhone],
      ["services", i.services.length > 0],
      ["source URL", i.hasSourceUrl],
    ];
    const present = checks.filter(([, ok]) => ok).length;
    const missingFields = checks.filter(([, ok]) => !ok).map(([n]) => n);
    factors.push({
      name: "Completeness",
      points: Math.round((15 * present) / checks.length),
      max: 15,
      evidence: `${present} of ${checks.length} key fields${missingFields.length ? ` (missing: ${missingFields.join(", ")})` : ""}`,
    });

    const score = Math.max(0, Math.min(100, factors.reduce((s, f) => s + f.points, 0)));
    const explanation = `Rule-based score ${score}/100 (not AI). ` + factors.map((f) => `${f.name}: ${f.points}/${f.max} — ${f.evidence}`).join("; ") + ".";

    const pain: string[] = [];
    if (!i.websiteUrl) pain.push("No website, so customers can only ask by phone or social media.");
    else if (i.websiteStatus === "BROKEN") pain.push("Website appears broken, so enquiries may be lost.");
    if (i.bookingPlatform) pain.push("Questions about prices, services and availability still reach staff outside the booking page.");
    else if (i.hasPhone) pain.push("Appointments seem to be booked by phone or messages, which ties up staff and misses after-hours enquiries.");
    if (appt.length >= 3) pain.push("Several services and prices to explain, which an assistant can answer instantly.");

    const missing: string[] = [];
    if (!i.hasEmail) missing.push("No business email recorded");
    if (!i.bookingPlatform) missing.push("Booking platform not identified");
    if (i.websiteUrl && i.websiteStatus === "UNKNOWN") missing.push("Website not checked");
    if (i.independence === "UNKNOWN") missing.push("Independent / chain / franchise not confirmed");
    // Listed for the human, never scored:
    if (i.legalStatus !== "VERIFIED_MANUAL") missing.push("Legal status (company / sole trader / partnership) not verified");
    if (i.legalForm === "UNKNOWN") missing.push("Legal form unknown");
    if (!i.hasSourceUrl) missing.push("No source URL for the lead");

    const valueProposition = i.bookingPlatform
      ? `Yasmine answers ${i.name}'s customer questions on chat and messages around the clock and sends them to the existing booking flow.`
      : `Yasmine answers ${i.name}'s customer questions and books, moves and cancels appointments in English, French, Spanish and Arabic, day and night.`;
    const outreachAngle = pain.length ? `Lead with: ${pain[0]}` : "Not enough information for a specific angle yet. Verify the business first.";

    return { score, factors, explanation, painPoints: pain, valueProposition, outreachAngle, missingInfo: missing };
  }
}

export function scoringInputHash(i: ScoringInput): string {
  const sorted = Object.fromEntries(Object.keys(i).sort().map((k) => [k, (i as unknown as Record<string, unknown>)[k]]));
  return sha256Hex(JSON.stringify(sorted));
}

export const defaultScorer: LeadScorer = new DeterministicScorer();
