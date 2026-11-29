-- Phase 5 (M1 review fixes): phone-number suppressions. Additive only.
ALTER TYPE "SuppressionKind" ADD VALUE IF NOT EXISTS 'PHONE';
