"use client";

import { Button } from "@/components/ui/button";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="grid justify-items-center gap-3 rounded-xl border p-8 text-center">
      <h2 className="text-lg font-medium">Something went wrong</h2>
      <p className="max-w-sm text-sm text-muted-foreground">The page could not be loaded. Please try again.</p>
      <Button variant="outline" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
