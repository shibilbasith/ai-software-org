import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";

/**
 * Wraps an API call in a mutation. Errors are toasted and every query is
 * refreshed by the global MutationCache; `success` adds a confirmation toast.
 */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>, success?: string | ((r: R) => string)) {
  const m = useMutation({
    mutationFn: (args: A) => fn(...args),
    onSuccess: (r) => {
      if (success) toast.success(typeof success === "function" ? success(r) : success);
    },
  });
  return {
    run: (...args: A) => m.mutateAsync(args),
    pending: m.isPending,
  };
}
