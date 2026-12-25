import type { ReactNode } from "react";

export function AuthHeading({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <div className="mb-6 grid gap-1.5">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
    </div>
  );
}

/** Neutral confirmation panel (used for "check your email" and generic outcomes). */
export function Notice({
  title,
  children,
  tone = "info",
}: {
  title: string;
  children?: ReactNode;
  tone?: "info" | "success" | "error";
}) {
  const toneClass =
    tone === "error"
      ? "border-destructive/30 bg-destructive/10"
      : tone === "success"
        ? "border-primary/30 bg-primary/10"
        : "bg-muted/50";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`grid gap-1 rounded-lg border p-4 ${toneClass}`}>
      <p className="font-medium">{title}</p>
      {children && <div className="text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}
