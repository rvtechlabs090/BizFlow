"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

type Props = { children: ReactNode; fallback?: ReactNode };
type State = { failed: boolean };

/** Catches render errors below it and offers a retry; no error details are shown to the user. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI error boundary caught an error", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      this.props.fallback ?? (
        <div role="alert" className="grid justify-items-center gap-3 rounded-xl border p-8 text-center">
          <h2 className="text-lg font-medium">Something went wrong</h2>
          <p className="max-w-sm text-sm text-muted-foreground">
            This section failed to load. You can try again, or reload the page.
          </p>
          <Button variant="outline" onClick={() => this.setState({ failed: false })}>
            Try again
          </Button>
        </div>
      )
    );
  }
}
