// Automatic sending is permanently off: the real constant, no mock.
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { SAFETY } from "@/lib/safety";
import { createCampaign } from "@/lib/outreach/campaigns";
import { SAMPLE_STEPS } from "@/lib/outreach/personalize";
import { AutoSendLocked, getAutoSendSettings, runAutoSend, saveAutoSendSettings, setCampaignAutoSend } from "@/lib/outreach/autosend";
import { makeUser, resetDb } from "./helpers";

let actorId: string;
beforeEach(async () => {
  await resetDb();
  actorId = (await makeUser()).user.id;
});

describe("automatic sending hard lock", () => {
  it("the constant is off", () => {
    expect(SAFETY.autoSendAllowed).toBe(false);
  });

  it("a run returns 'locked' before reading any setting, even if the stored setting says on", async () => {
    await prisma.appSetting.create({ data: { key: "autoSend", value: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], startTime: "00:00", endTime: "23:59" } } });
    expect(await runAutoSend(prisma)).toMatchObject({ status: "locked" });
  });

  it("neither the global setting nor a campaign can be switched on", async () => {
    await expect(saveAutoSendSettings(prisma, { enabled: true }, actorId)).rejects.toBeInstanceOf(AutoSendLocked);
    expect((await getAutoSendSettings(prisma)).enabled).toBe(false);
    const c = await createCampaign(prisma, { name: "Locked" }, actorId, SAMPLE_STEPS);
    await expect(setCampaignAutoSend(prisma, { campaignId: c.id, on: true, actorId })).rejects.toBeInstanceOf(AutoSendLocked);
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } })).autoSend).toBe(false);
    // Switching off is always allowed.
    await saveAutoSendSettings(prisma, { enabled: false }, actorId);
  });
});
