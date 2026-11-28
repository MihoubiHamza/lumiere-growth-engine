// Creates the owner account, or resets its password with --reset.
// Usage:  npm run user:create -- --email you@example.com --name "Your Name"
//         npm run user:create -- --reset --email you@example.com
// The password is typed at a hidden prompt. For automated tests only, it can
// come from LGE_NEW_PASSWORD instead. It is never printed.
import "dotenv/config";
import readline from "node:readline";
import { parseArgs } from "node:util";
import { createPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { hashPassword, passwordProblem } from "@/lib/auth/password";

/** Reads a line without echoing it (raw mode). */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      const rl = readline.createInterface({ input: stdin });
      rl.once("line", (line) => {
        rl.close();
        resolve(line);
      });
      return;
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (c === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (c === "\u007f" || c === "\b") buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on("data", onData);
  });
}

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => {
      rl.close();
      resolve(a.trim());
    });
  });
}

async function main() {
  const { values } = parseArgs({
    options: { email: { type: "string" }, name: { type: "string" }, reset: { type: "boolean", default: false } },
  });
  const prisma = createPrisma();
  try {
    const email = (values.email ?? (await ask("Email: "))).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("That email address doesn't look right.");

    const existing = await prisma.user.findUnique({ where: { email } });
    if (values.reset && !existing) throw new Error(`No account for ${email}.`);
    if (!values.reset && existing) throw new Error(`${email} already exists. Use --reset to change its password.`);
    if (!values.reset && (await prisma.user.count()) > 0) {
      throw new Error("An owner account already exists. Phase 1 supports one account.");
    }

    let password = process.env.LGE_NEW_PASSWORD;
    if (!password) {
      password = await askHidden("Password (min 12 characters): ");
      const again = await askHidden("Repeat password: ");
      if (password !== again) throw new Error("The passwords don't match.");
    }
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);

    const passwordHash = await hashPassword(password);
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: { passwordHash } });
      await prisma.session.deleteMany({ where: { userId: existing.id } });
      await audit(prisma, { actorId: existing.id, action: "auth.password_reset_cli", entityType: "User", entityId: existing.id });
      console.log(`Password changed for ${email}. All sessions were signed out.`);
    } else {
      const name = (values.name ?? (await ask("Your name: "))).trim() || email.split("@")[0];
      const user = await prisma.user.create({ data: { email, name, passwordHash } });
      await audit(prisma, { actorId: user.id, action: "auth.user_created_cli", entityType: "User", entityId: user.id });
      console.log(`Created ${email}. Sign in at ${process.env.APP_URL ?? "http://127.0.0.1:3000"}/login`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
