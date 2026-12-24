import type { Metadata } from "next";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";

export const metadata: Metadata = { title: "Settings" };

/** Placeholder navigation target; Part B replaces it with the settings hub and sub-pages. */
export default async function SettingsPage() {
  await getCtxOrRedirect();
  return (
    <div className="grid gap-2">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <p className="text-sm text-muted-foreground">Business, users, roles, modules, branches and audit settings are coming next.</p>
    </div>
  );
}
