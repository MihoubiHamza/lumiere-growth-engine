import crypto from "node:crypto";
import { inject } from "vitest";

// Must run before any module imports src/lib/db.ts.
process.env.DATABASE_URL = inject("databaseUrl");
process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
