// Lead qualification. Phase 1 uses a deterministic, rule-based scorer that runs
// locally (no AI API). The LeadScorer interface lets an AI-backed scorer plug in
// later, behind a fake provider in tests.
import { sha256Hex } from "@/lib/crypto";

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
  city: string | null;
  postcode: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  hasSourceUrl: boolean;
}

export interface ScoringResult {
  score: number;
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

const SALON_CATEGORIES = new Set(["HAIR_SALON", "BARBER", "BEAUTY_SALON", "NAIL_SALON", "SPA"]);

export class DeterministicScorer implements LeadScorer {
  readonly name = "deterministic";
  readonly version = "1";

  async score(i: ScoringInput): Promise<ScoringResult> {
    const parts: { points: number; why: string }[] = [];
    const pain: string[] = [];
    const missing: string[] = [];

    if (SALON_CATEGORIES.has(i.category)) parts.push({ points: 10, why: "salon-type business" });

    if (i.websiteStatus === "WORKING") parts.push({ points: 15, why: "working website" });
    else if (i.websiteStatus === "NONE") pain.push("No website, so customers can only ask by phone or social media.");
    else if (i.websiteStatus === "BROKEN") pain.push("Website appears broken, so enquiries may be lost.");
    else missing.push("Website status not checked");

    if (i.hasEmail) parts.push({ points: 15, why: "publicly listed business email" });
    else missing.push("No business email recorded");
    if (i.hasPhone) parts.push({ points: 10, why: "publicly listed phone" });

    if (i.bookingPlatform) {
      parts.push({ points: 10, why: `uses a booking platform (${i.bookingPlatform})` });
      pain.push("Questions about prices, services and availability still reach staff outside the booking page.");
    } else {
      if (i.hasPhone) {
        parts.push({ points: 10, why: "bookings appear to be handled by phone or messages" });
        pain.push("Appointments seem to be booked by phone or messages, which ties up staff and misses after-hours enquiries.");
      }
      missing.push("Booking platform not identified");
    }

    if (i.independence === "INDEPENDENT") parts.push({ points: 15, why: "independent business (decides locally)" });
    else if (i.independence === "CHAIN") {
      parts.push({ points: -10, why: "part of a chain (central systems likely)" });
    } else if (i.independence === "UNKNOWN") missing.push("Independent / chain / franchise not confirmed");

    if (i.services.length >= 3) {
      parts.push({ points: 10, why: `${i.services.length} services listed (more enquiries to answer)` });
      pain.push("Several services and prices to explain, which an assistant can answer instantly.");
    } else if (i.services.length === 0) missing.push("Services not recorded");

    if (i.legalStatus === "VERIFIED_MANUAL") parts.push({ points: 5, why: "legal status verified" });
    else missing.push("Legal status (company / sole trader / partnership) not verified");
    if (i.legalForm === "UNKNOWN") missing.push("Legal form unknown");

    if (i.city || i.postcode) parts.push({ points: 5, why: "location recorded" });
    else missing.push("Location not recorded");
    if (!i.hasSourceUrl) missing.push("No source URL for the lead");

    const raw = parts.reduce((s, p) => s + p.points, 0);
    const score = Math.max(0, Math.min(100, raw));

    const explanation =
      parts.length === 0
        ? "No positive signals recorded yet."
        : `Score ${score}/100 from: ` + parts.map((p) => `${p.why} (${p.points >= 0 ? "+" : ""}${p.points})`).join("; ") + ".";

    const valueProposition = i.bookingPlatform
      ? `Yasmine answers ${i.name}'s customer questions on chat and messages around the clock and sends them to the existing booking flow.`
      : `Yasmine answers ${i.name}'s customer questions and books, moves and cancels appointments in English, French, Spanish and Arabic, day and night.`;

    const outreachAngle = pain.length
      ? `Lead with: ${pain[0]}`
      : "Not enough information for a specific angle yet. Verify the business first.";

    return { score, explanation, painPoints: pain, valueProposition, outreachAngle, missingInfo: missing };
  }
}

export function scoringInputHash(i: ScoringInput): string {
  return sha256Hex(JSON.stringify(i, Object.keys(i).sort()));
}

export const defaultScorer: LeadScorer = new DeterministicScorer();
