import type { Metadata } from "next";
import { ActionForm, FormField } from "@/components/forms/ActionForm";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getTenantProfile } from "@/modules/core";
import { getCtxOrRedirect } from "../../../_lib/getCtxOrRedirect";
import { orForbidden } from "../../../_lib/forbidden";
import { SelectField } from "../_components/fields";
import { updateBusinessAction } from "./actions";

export const metadata: Metadata = { title: "Business settings" };

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
].map((label, i) => ({ value: String(i + 1), label }));

export default async function BusinessPage() {
  const ctx = await getCtxOrRedirect();
  return orForbidden(async () => {
    const p = await getTenantProfile(ctx);
    const canEdit = ctx.permissions.has("core.tenant.manage");
    return (
      <Card>
        <CardHeader>
          <CardTitle><h2>Business profile</h2></CardTitle>
          <CardDescription>
            {canEdit ? "Details used on documents and reports." : "You can view these details but not change them."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canEdit ? (
            <ActionForm action={updateBusinessAction} submitLabel="Save changes" pendingLabel="Saving..." className="max-w-2xl">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField name="name" label="Business name" required defaultValue={p.name} maxLength={120} />
                <FormField name="legalName" label="Legal name" required defaultValue={p.legalName ?? ""} maxLength={120} />
                <FormField name="brn" label="Business registration no." defaultValue={p.brn ?? ""} maxLength={50} />
                <FormField name="phone" label="Phone" type="tel" defaultValue={p.phone ?? ""} maxLength={20} />
                <FormField name="epfRegNo" label="EPF registration no." defaultValue={p.epfRegNo ?? ""} maxLength={50} />
                <FormField name="etfRegNo" label="ETF registration no." defaultValue={p.etfRegNo ?? ""} maxLength={50} />
                <FormField name="taxRef" label="Tax reference" defaultValue={p.taxRef ?? ""} maxLength={50} />
                <SelectField name="fiscalYearStart" label="Fiscal year starts in" options={MONTHS} defaultValue={String(p.fiscalYearStart)} />
                <FormField name="country" label="Country (ISO code)" required defaultValue={p.country} maxLength={2} hint="For example LK." />
                <FormField name="currency" label="Currency (ISO code)" required defaultValue={p.currency} maxLength={3} hint="For example LKR." />
                <FormField name="timezone" label="Time zone" required defaultValue={p.timezone} hint="For example Asia/Colombo." />
              </div>
              <FormField name="address" label="Address" defaultValue={p.address ?? ""} maxLength={500} />
            </ActionForm>
          ) : (
            <dl className="grid max-w-2xl gap-4 sm:grid-cols-2">
              {[
                ["Business name", p.name],
                ["Legal name", p.legalName],
                ["Business registration no.", p.brn],
                ["Phone", p.phone],
                ["EPF registration no.", p.epfRegNo],
                ["ETF registration no.", p.etfRegNo],
                ["Tax reference", p.taxRef],
                ["Fiscal year starts in", MONTHS[p.fiscalYearStart - 1]?.label],
                ["Country", p.country],
                ["Currency", p.currency],
                ["Time zone", p.timezone],
                ["Address", p.address],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="text-sm">{v || "Not set"}</dd>
                </div>
              ))}
            </dl>
          )}
        </CardContent>
      </Card>
    );
  });
}
