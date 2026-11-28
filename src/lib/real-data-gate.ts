// The real-data gate. Real prospect data (REAL records, OSM extracts, website
// fetching, Companies House calls) is allowed only when BOTH keys are set:
//   1. .env: LGE_REAL_DATA_GATE=legal-review-complete  (added by the owner by hand,
//      after the Algerian legal review in docs/compliance/algeria-law-18-07.md)
//   2. the "Real-data discovery" switch in Settings, turned on with a typed
//      confirmation sentence (audit-logged).
// Either key missing → closed. Closed is the default.
import type { Db, Tx } from "@/lib/db";
import { audit } from "@/lib/audit";

export const REAL_DATA_ENV_KEY = "LGE_REAL_DATA_GATE";
export const REAL_DATA_ENV_VALUE = "legal-review-complete";
export const REAL_DATA_SETTING = "realDataDiscovery";
export const REAL_DATA_CONFIRMATION = "I confirm the legal review is complete";

export class RealDataGateClosed extends Error {
  constructor(message = "Real-data processing is switched off. It needs the legal review and both safety keys (see Settings).") {
    super(message);
    this.name = "RealDataGateClosed";
  }
}

export interface RealDataGateStatus {
  envKeySet: boolean;
  settingOn: boolean;
  open: boolean;
  settingChangedAt: Date | null;
}

export function envKeySet(): boolean {
  return process.env[REAL_DATA_ENV_KEY] === REAL_DATA_ENV_VALUE;
}

export async function realDataGate(db: Db | Tx): Promise<RealDataGateStatus> {
  const row = await db.appSetting.findUnique({ where: { key: REAL_DATA_SETTING } });
  const settingOn = (row?.value as { on?: boolean } | undefined)?.on === true;
  const env = envKeySet();
  return { envKeySet: env, settingOn, open: env && settingOn, settingChangedAt: row?.updatedAt ?? null };
}

export async function assertRealDataAllowed(db: Db | Tx) {
  if (!(await realDataGate(db)).open) throw new RealDataGateClosed();
}

/**
 * Turns the Settings switch on or off. Turning it on needs the .env key and
 * the exact confirmation sentence. Turning it off is always allowed.
 */
export async function setRealDataSetting(
  db: Db,
  args: { on: boolean; confirmation?: string; actorId: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (args.on) {
    if (!envKeySet()) {
      return { ok: false, error: `The ${REAL_DATA_ENV_KEY} key is not set in .env. Add it only after the legal review.` };
    }
    if ((args.confirmation ?? "").trim() !== REAL_DATA_CONFIRMATION) {
      return { ok: false, error: `Type the sentence exactly: "${REAL_DATA_CONFIRMATION}".` };
    }
  }
  await db.appSetting.upsert({
    where: { key: REAL_DATA_SETTING },
    create: { key: REAL_DATA_SETTING, value: { on: args.on }, updatedById: args.actorId },
    update: { value: { on: args.on }, updatedById: args.actorId },
  });
  await audit(db, {
    actorId: args.actorId,
    action: args.on ? "safety.real_data_on" : "safety.real_data_off",
    entityType: "AppSetting",
    entityId: REAL_DATA_SETTING,
  });
  return { ok: true };
}
