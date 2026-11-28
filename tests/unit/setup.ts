import crypto from "node:crypto";

// Unit tests never touch a database. A fixed throwaway key for encryption tests.
process.env.APP_ENCRYPTION_KEY ??= crypto.randomBytes(32).toString("base64");
