import { cookies } from "next/headers";
import { ErrorBoundary } from "@/components/feedback/ErrorBoundary";
import { Sidebar } from "@/components/layout/Sidebar";
import { Topbar } from "@/components/layout/Topbar";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { buildNavigation, getShellInfo, listMyWorkspaces } from "@/modules/core";
import { getCtxOrRedirect } from "../_lib/getCtxOrRedirect";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getCtxOrRedirect();
  const [shell, workspaces] = await Promise.all([getShellInfo(ctx), listMyWorkspaces(ctx)]);
  const items = buildNavigation(ctx, [...ctx.enabledModules]);
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <div className="flex min-h-screen flex-1">
      <aside className="hidden w-60 shrink-0 border-r md:block">
        <div className="sticky top-0 h-screen">
          <Sidebar items={items} tenantName={shell.tenantName} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          items={items}
          tenantName={shell.tenantName}
          userName={shell.userName}
          userEmail={shell.userEmail}
          workspaces={workspaces}
          theme={theme}
        />
        <main id="main" className="flex-1 p-4 sm:p-6">
          <ErrorBoundary>{children}</ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
