-- Phase 4 hardening (acceptance audit). Additive only: new nullable or defaulted
-- columns, one relaxed NOT NULL, a backfill, a unique index and an updated trigger.
-- No row is deleted.

ALTER TABLE "Conversation" ADD COLUMN "classificationStale" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "mergedIntoId" TEXT;

ALTER TABLE "InboundMessage" ADD COLUMN "messageRefKey" TEXT;

-- A note on an inbox conversation not yet linked to a lead has no lead.
ALTER TABLE "Note" ALTER COLUMN "businessId" DROP NOT NULL;

-- Message-ID key: without angle brackets, trimmed, lower-case. Of any existing
-- duplicates, only the earliest keeps the key (the others stay, unkeyed).
-- The guard trigger doesn't cover this new column yet, so the backfill is allowed.
UPDATE "InboundMessage" SET "messageRefKey" = lower(btrim(btrim("messageRef"), '<>'))
WHERE "messageRef" IS NOT NULL AND btrim(btrim("messageRef"), '<>') <> '';

WITH ranked AS (
  SELECT "id", row_number() OVER (PARTITION BY "provider", "messageRefKey" ORDER BY "createdAt", "id") AS rn
  FROM "InboundMessage" WHERE "messageRefKey" IS NOT NULL
)
UPDATE "InboundMessage" m SET "messageRefKey" = NULL FROM ranked r WHERE r."id" = m."id" AND r.rn > 1;

CREATE UNIQUE INDEX "InboundMessage_provider_messageRefKey_key" ON "InboundMessage"("provider", "messageRefKey");

-- The guard now also freezes messageRefKey. conversationId may change, so that
-- merging two leads can fold one conversation into the other; the message's
-- content, sender, times and references stay frozen.
CREATE OR REPLACE FUNCTION inbound_message_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'InboundMessage history cannot be deleted';
  END IF;
  IF (NEW."id", NEW."provider", NEW."providerMessageId", NEW."messageRef", NEW."messageRefKey", NEW."inReplyTo", NEW."threadRef",
      NEW."fromEmail", NEW."toEmail", NEW."subject", NEW."body", NEW."receivedAt", NEW."simulated", NEW."matchMethod", NEW."matchDetail",
      NEW."relatedMessageId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."provider", OLD."providerMessageId", OLD."messageRef", OLD."messageRefKey", OLD."inReplyTo", OLD."threadRef",
      OLD."fromEmail", OLD."toEmail", OLD."subject", OLD."body", OLD."receivedAt", OLD."simulated", OLD."matchMethod", OLD."matchDetail",
      OLD."relatedMessageId", OLD."createdAt") THEN
    RAISE EXCEPTION 'An inbound message cannot be changed (only its classification, or its conversation when leads are merged)';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
