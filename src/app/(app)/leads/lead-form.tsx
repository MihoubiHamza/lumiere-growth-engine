"use client";

import { useActionState } from "react";
import type { Business } from "@/generated/prisma/browser";
import { BusinessCategory, ContactKind, DataOrigin, Independence, WebsiteStatus } from "@/generated/prisma/enums";
import { CATEGORY_LABEL, CONTACT_KIND_LABEL, INDEPENDENCE_LABEL, WEBSITE_STATUS_LABEL } from "@/lib/leads/constants";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FormMessage, NativeSelect, SubmitButton, type ActionState } from "@/components/forms";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export function LeadForm({ action, lead, mode, allowReal = false }: { action: Action; lead?: Business; mode: "create" | "edit"; allowReal?: boolean }) {
  const [state, formAction] = useActionState<ActionState, FormData>(action, {});
  const fe = state.fieldErrors ?? {};
  // After an error, refill from what was submitted (React resets forms after an action).
  const v = (name: string, fallback: string | undefined | null) => state.values?.[name] ?? fallback ?? "";
  return (
    <form action={formAction} className="grid gap-6">
      <FormMessage state={state} />

      <Card>
        <CardHeader>
          <CardTitle>Business</CardTitle>
          <CardDescription>Only fictional businesses in Phase 1.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Business name" htmlFor="name" error={fe.name} className="sm:col-span-2">
            <Input id="name" name="name" defaultValue={v("name", lead?.name)} required maxLength={200} />
          </Field>
          <Field label="Category" htmlFor="category" error={fe.category}>
            <NativeSelect id="category" name="category" defaultValue={v("category", lead?.category ?? BusinessCategory.HAIR_SALON)}>
              {Object.values(BusinessCategory).map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Independent / chain" htmlFor="independence" error={fe.independence}>
            <NativeSelect id="independence" name="independence" defaultValue={v("independence", lead?.independence ?? Independence.UNKNOWN)}>
              {Object.values(Independence).map((v) => (
                <option key={v} value={v}>
                  {INDEPENDENCE_LABEL[v]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Registered (legal) name" htmlFor="legalName" error={fe.legalName}>
            <Input id="legalName" name="legalName" defaultValue={v("legalName", lead?.legalName ?? "")} maxLength={200} />
          </Field>
          <Field label="Company number" htmlFor="companyNumber" error={fe.companyNumber} hint="Legal status is verified separately, by hand.">
            <Input id="companyNumber" name="companyNumber" defaultValue={v("companyNumber", lead?.companyNumber ?? "")} maxLength={10} />
          </Field>
          <Field label="Services" htmlFor="services" error={fe.services} hint="Separate with commas or semicolons." className="sm:col-span-2">
            <Textarea id="services" name="services" rows={2} defaultValue={v("services", lead?.services.join("; ") ?? "")} />
          </Field>
          <Field label="Booking platform" htmlFor="bookingPlatform" error={fe.bookingPlatform}>
            <Input id="bookingPlatform" name="bookingPlatform" defaultValue={v("bookingPlatform", lead?.bookingPlatform ?? "")} maxLength={80} />
          </Field>
          <Field label="Data origin" htmlFor="dataOrigin" error={fe.dataOrigin}>
            <NativeSelect id="dataOrigin" name="dataOrigin" defaultValue={v("dataOrigin", lead?.dataOrigin ?? DataOrigin.FICTIONAL)}>
              <option value={DataOrigin.FICTIONAL}>Fictional sample</option>
              <option value={DataOrigin.TEST}>Test record</option>
              {allowReal || lead?.dataOrigin === DataOrigin.REAL ? <option value={DataOrigin.REAL}>Real business</option> : null}
            </NativeSelect>
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Website and location</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Website" htmlFor="websiteUrl" error={fe.websiteUrl} hint="Use an example.com or .example address.">
            <Input id="websiteUrl" name="websiteUrl" defaultValue={v("websiteUrl", lead?.websiteUrl ?? "")} placeholder="https://salon.example" />
          </Field>
          <Field label="Website status" htmlFor="websiteStatus" error={fe.websiteStatus}>
            <NativeSelect id="websiteStatus" name="websiteStatus" defaultValue={v("websiteStatus", lead?.websiteStatus ?? WebsiteStatus.UNKNOWN)}>
              {Object.values(WebsiteStatus).map((v) => (
                <option key={v} value={v}>
                  {WEBSITE_STATUS_LABEL[v]}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Address" htmlFor="addressLine" error={fe.addressLine} className="sm:col-span-2">
            <Input id="addressLine" name="addressLine" defaultValue={v("addressLine", lead?.addressLine ?? "")} maxLength={200} />
          </Field>
          <Field label="City / town" htmlFor="city" error={fe.city}>
            <Input id="city" name="city" defaultValue={v("city", lead?.city ?? "")} maxLength={100} />
          </Field>
          <Field label="Postcode" htmlFor="postcode" error={fe.postcode}>
            <Input id="postcode" name="postcode" defaultValue={v("postcode", lead?.postcode ?? "")} maxLength={10} />
          </Field>
          <Field label="Region" htmlFor="region" error={fe.region}>
            <Input id="region" name="region" defaultValue={v("region", lead?.region ?? "")} maxLength={100} />
          </Field>
          <Field label="Country code" htmlFor="countryCode" error={fe.countryCode}>
            <Input id="countryCode" name="countryCode" defaultValue={v("countryCode", lead?.countryCode ?? "GB")} maxLength={2} />
          </Field>
        </CardContent>
      </Card>

      {mode === "create" ? (
        <Card>
          <CardHeader>
            <CardTitle>Contact and source</CardTitle>
            <CardDescription>More contacts can be added on the lead page.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Business email" htmlFor="email" error={fe.email}>
              <Input id="email" name="email" defaultValue={v("email", "")} type="email" placeholder="info@salon.example" />
            </Field>
            <Field label="Email type" htmlFor="emailKind" hint="Role addresses (info@, bookings@) are detected automatically.">
              <NativeSelect id="emailKind" name="emailKind" defaultValue={v("emailKind", ContactKind.UNKNOWN)}>
                {Object.values(ContactKind).map((v) => (
                  <option key={v} value={v}>
                    {CONTACT_KIND_LABEL[v]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Phone" htmlFor="phone" error={fe.phone} hint="Ofcom drama numbers only, e.g. 07700 900123.">
              <Input id="phone" name="phone" defaultValue={v("phone", "")} type="tel" />
            </Field>
            <Field label="Source URL" htmlFor="sourceUrl" error={fe.sourceUrl} hint="Where this lead was found.">
              <Input id="sourceUrl" name="sourceUrl" defaultValue={v("sourceUrl", "")} placeholder="https://directory.example/salon" />
            </Field>
            <Field label="Source note" htmlFor="sourceNote" className="sm:col-span-2">
              <Input id="sourceNote" name="sourceNote" defaultValue={v("sourceNote", "")} maxLength={500} placeholder="e.g. Invented for the demo" />
            </Field>
            <label className="flex items-start gap-2 text-sm sm:col-span-2">
              <input type="checkbox" name="confirmFictional" defaultChecked={state.values?.confirmFictional === "on"} className="mt-0.5 size-4 accent-primary" />
              <span>
                {allowReal ? "I have checked where this record comes from." : "This record is fictional or test data, not a real business or person."}
                {fe.confirmFictional ? <span className="block text-xs text-destructive">{fe.confirmFictional}</span> : null}
              </span>
            </label>
          </CardContent>
        </Card>
      ) : null}

      <div className="flex justify-end gap-2">
        <SubmitButton>{mode === "create" ? "Create lead" : "Save changes"}</SubmitButton>
      </div>
    </form>
  );
}
