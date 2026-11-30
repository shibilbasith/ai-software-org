import { AlertTriangle } from "lucide-react";
import { Link, isRouteErrorResponse, useRouteError } from "react-router";

export function RouteError() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : "Unknown error";
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div className="max-w-md rounded-lg border bg-card p-6 text-center">
        <AlertTriangle className="mx-auto mb-3 size-5 text-blocked" />
        <h1 className="mb-1 font-semibold">This view crashed</h1>
        <p className="mb-4 font-mono text-[12px] text-muted-foreground">{message}</p>
        <Link to="/" className="text-[13px] font-medium text-primary underline">
          Back to overview
        </Link>
      </div>
    </div>
  );
}
