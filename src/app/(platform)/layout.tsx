import { ShieldCheckIcon } from "lucide-react";

/** Minimal shell for platform staff: no tenant navigation, clearly separate from the customer app. */
export default function PlatformLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-1 flex-col bg-muted/30">
      <header className="border-b bg-card">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-2 px-4">
          <ShieldCheckIcon className="size-5 text-primary" aria-hidden="true" />
          <span className="text-base font-semibold">BizOS Platform</span>
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Staff only</span>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
        {children}
      </main>
    </div>
  );
}
