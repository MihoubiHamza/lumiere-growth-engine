"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { completeMfaLogin, loginWithPassword } from "@/lib/auth/login";
import { deleteSessionByToken } from "@/lib/auth/sessions";
import { clearSessionCookie, getSessionToken, requestInfo, setSessionCookie } from "@/lib/auth/server";
import type { ActionState } from "@/components/forms";

const loginSchema = z.object({
  email: z.string().trim().email("Enter your email address.").max(254),
  password: z.string().min(1, "Enter your password.").max(256),
});

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = loginSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form.", values: { email: String(formData.get("email") ?? "") } };
  const { ip, userAgent } = await requestInfo();
  const res = await loginWithPassword(prisma, { ...parsed.data, ip, userAgent });
  if (!res.ok) {
    return {
      error: res.error === "blocked" ? "Too many failed attempts. Wait 15 minutes and try again." : "Email or password is incorrect.",
      values: { email: parsed.data.email },
    };
  }
  await setSessionCookie(res.token, res.expiresAt);
  redirect(res.mfaPending ? "/login/verify" : "/");
}

export async function verifyMfaAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const code = String(formData.get("code") ?? "");
  const token = await getSessionToken();
  if (!token) redirect("/login");
  const { ip, userAgent } = await requestInfo();
  const res = await completeMfaLogin(prisma, { pendingToken: token, code, ip, userAgent });
  if (!res.ok) {
    if (res.error === "expired") {
      await clearSessionCookie();
      redirect("/login");
    }
    return { error: res.error === "blocked" ? "Too many failed attempts. Wait 15 minutes." : "That code didn't work. Try the current one." };
  }
  await setSessionCookie(res.token, res.expiresAt);
  redirect("/");
}

export async function logoutAction() {
  const token = await getSessionToken();
  if (token) await deleteSessionByToken(prisma, token);
  await clearSessionCookie();
  redirect("/login");
}
