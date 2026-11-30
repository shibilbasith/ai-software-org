import { MutationCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 1000, retry: 1, refetchOnWindowFocus: true },
  },
  mutationCache: new MutationCache({
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
    // Every mutation changes organisation state; refresh whatever is on screen.
    onSettled: () => queryClient.invalidateQueries(),
  }),
});
