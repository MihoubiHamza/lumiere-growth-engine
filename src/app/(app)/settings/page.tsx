import type { Metadata } from "next";
import QRCode from "qrcode";
import { CheckIcon, XIcon } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/server";
import { pendingTotpSecret } from "@/lib/auth/login";
import { otpauthUri } from "@/lib/auth/totp";
import { SAFETY } from "@/lib/safety";
import { REAL_DATA_CONFIRMATION, REAL_DATA_ENV_KEY, REAL_DATA_ENV_VALUE, realDataGate } from "@/lib/real-data-gate";
import { formatDateTime } from "@/lib/format";
import { PageHeader } from "@/components/badges";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { beginTotpAction } from "./actions";
import { ConfirmTotpForm, DisableTotpForm } from "./totp-forms";
import { RealDataForm } from "./real-data-form";
import { OutreachSettings } from "./outreach-settings";
import { MailboxSettings } from "./mailbox-settings";

export const metadata: Metadata = { title: "Settings" };

const SAFETY_ROWS: { label: string; on: boolean; detail: string }[] = [
  { label: "Real email sending", on: SAFETY.outreachEnabled, detail: "No live email provider is connected. Outreach uses a fake provider: sends are simulated and nothing leaves this computer." },
  { label: "External AI calls", on: SAFETY.externalAiCalls, detail: "Scoring is a local, rule-based placeholder." },
  { label: "Payments", on: SAFETY.paymentsEnabled, detail: "No payment provider is connected." },
];

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const sp = await searchParams;
  const policyCountry = typeof sp.policyCountry === "string" && /^[A-Za-z]{2}$/.test(sp.policyCountry) ? sp.policyCountry.toUpperCase() : "GB";
  const policyScope = sp.policyScope === "LIVE" ? "LIVE" : "DEMO";
  const user = await requireUser();
  const full = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  const pending = full.totpEnabledAt ? null : await pendingTotpSecret(prisma, user.id);
  const qr = pending ? await QRCode.toDataURL(otpauthUri(pending, full.email), { margin: 1, width: 180 }) : null;
  const gate = await realDataGate(prisma);
  const [audit, sessions] = await Promise.all([
    prisma.auditLog.findMany({ orderBy: { id: "desc" }, take: 30, include: { actor: { select: { name: true } } } }),
    prisma.session.count({ where: { userId: user.id, mfaPending: false, expiresAt: { gt: new Date() } } }),
  ]);

  return (
    <div className="grid gap-6">
      <PageHeader title="Settings" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Account</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 text-sm">
            <p>
              <span className="text-muted-foreground">Name:</span> {full.name}
            </p>
            <p>
              <span className="text-muted-foreground">Email:</span> {full.email}
            </p>
            <p>
              <span className="text-muted-foreground">Active sessions:</span> {sessions}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">To change the password, run <code>npm run user:create -- --reset</code> in a terminal.</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Two-factor authentication</CardTitle>
            <CardDescription>Codes from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            {full.totpEnabledAt ? (
              <>
                <p className="text-emerald-600 dark:text-emerald-400">On since {formatDateTime(full.totpEnabledAt)}.</p>
                <DisableTotpForm />
              </>
            ) : pending && qr ? (
              <>
                <p>Scan this code with your authenticator app, then enter the 6-digit code it shows.</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qr} alt="QR code for your authenticator app" width={180} height={180} className="rounded-md border bg-white" />
                <details>
                  <summary className="cursor-pointer text-xs">Can&apos;t scan? Show the setup key</summary>
                  <code className="mt-2 block rounded bg-muted p-2 text-xs break-all">{pending.match(/.{1,4}/g)?.join(" ")}</code>
                </details>
                <ConfirmTotpForm />
              </>
            ) : (
              <form action={beginTotpAction}>
                <p className="mb-3 text-muted-foreground">Off. Turn it on before this app is ever hosted.</p>
                <Button type="submit">Set up two-factor</Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>

      <Card id="real-data">
        <CardHeader>
          <CardTitle>Real data</CardTitle>
          <CardDescription>
            Off by default. Turn it on to find, store and contact real salons for your own use. You stay responsible for contacting them lawfully:
            each country also needs a reviewed live outreach policy (Settings → Outreach) before its salons are eligible. It needs two keys, and
            every change is audit-logged.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <ul className="grid gap-2">
            <li className="flex items-start gap-2">
              {gate.envKeySet ? <CheckIcon className="mt-0.5 size-4 text-amber-600" /> : <XIcon className="mt-0.5 size-4 text-emerald-600" />}
              <span>
                <span className="font-medium">Key 1, .env:</span> {gate.envKeySet ? "set" : "not set"}. Add it by hand:{" "}
                <code className="rounded bg-muted px-1 text-xs">
                  {REAL_DATA_ENV_KEY}={REAL_DATA_ENV_VALUE}
                </code>
                , then restart the app and the worker.
              </span>
            </li>
            <li className="flex items-start gap-2">
              {gate.settingOn ? <CheckIcon className="mt-0.5 size-4 text-amber-600" /> : <XIcon className="mt-0.5 size-4 text-emerald-600" />}
              <span>
                <span className="font-medium">Key 2, this switch:</span> {gate.settingOn ? "on" : "off"}
                {gate.settingChangedAt ? ` (changed ${formatDateTime(gate.settingChangedAt)})` : ""}.
              </span>
            </li>
          </ul>
          <p className={gate.open ? "font-medium text-amber-700 dark:text-amber-300" : "font-medium text-emerald-700 dark:text-emerald-300"}>
            {gate.open ? "Real data is ON." : "Real data is OFF. Fictional mode only."}
          </p>
          <RealDataForm settingOn={gate.settingOn} envKeySet={gate.envKeySet} sentence={REAL_DATA_CONFIRMATION} />
        </CardContent>
      </Card>

      <MailboxSettings notice={typeof sp.mailbox === "string" ? sp.mailbox : undefined} />

      <OutreachSettings country={policyCountry} scope={policyScope} />

      <Card>
        <CardHeader>
          <CardTitle>Fixed safety boundaries</CardTitle>
          <CardDescription>
            Fixed in code (src/lib/safety.ts). Changing them needs a code change and review, not a setting. Fictional and test records always pass the
            fictional-data guard.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y text-sm">
            {SAFETY_ROWS.map((r) => (
              <li key={r.label} className="flex items-start gap-3 py-2">
                {r.on ? <CheckIcon className="mt-0.5 size-4 text-amber-600" /> : <XIcon className="mt-0.5 size-4 text-emerald-600" />}
                <span className="w-40 shrink-0 font-medium">{r.label}</span>
                <span className="text-muted-foreground">
                  {r.on ? "On" : "Off"} · {r.detail}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Audit log</CardTitle>
          <CardDescription>Append-only: the database rejects changes and deletions. Latest 30 entries.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">When</th>
                  <th className="py-1.5 pr-3 font-medium">Who</th>
                  <th className="py-1.5 pr-3 font-medium">Action</th>
                  <th className="py-1.5 font-medium">Entity</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {audit.map((a) => (
                  <tr key={a.id.toString()}>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{formatDateTime(a.createdAt)}</td>
                    <td className="py-1.5 pr-3">{a.actor?.name ?? "system"}</td>
                    <td className="py-1.5 pr-3 font-mono">{a.action}</td>
                    <td className="py-1.5 font-mono text-muted-foreground">
                      {a.entityType}
                      {a.entityId ? ` ${a.entityId.slice(0, 10)}…` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
