import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/feedback/EmptyState";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { visibleSections } from "./_sections";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const ctx = await getCtxOrRedirect();
  const sections = visibleSections(ctx.permissions);
  if (sections.length === 0) {
    return (
      <EmptyState
        title="No settings available"
        description="Your role does not include access to any settings. Ask a business owner or administrator if you need it."
      />
    );
  }
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Settings sections">
      {sections.map((s) => (
        <li key={s.key}>
          <Link href={s.href} className="block rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <Card className="h-full transition-colors hover:bg-muted/50">
              <CardHeader>
                <CardTitle>{s.label}</CardTitle>
                <CardDescription>{s.description}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        </li>
      ))}
    </ul>
  );
}
