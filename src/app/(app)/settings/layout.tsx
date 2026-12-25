import { getCtxOrRedirect } from "../../_lib/getCtxOrRedirect";
import { SettingsNav } from "./_components/SettingsNav";
import { visibleSections } from "./_sections";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getCtxOrRedirect();
  const items = visibleSections(ctx.permissions).map(({ key, label, href }) => ({ key, label, href }));
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      </div>
      {items.length > 0 && <SettingsNav items={items} />}
      <div>{children}</div>
    </div>
  );
}
