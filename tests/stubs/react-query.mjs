// Stand-in for TanStack Query: a hook returns its own options, so a test can call
// queryFn and mutationFn directly, and the cache is a plain Map.
function createQueryClient() {
  const cache = new Map();
  const invalidated = [];
  const key = (queryKey) => JSON.stringify(queryKey);
  return {
    invalidated,
    reset() {
      cache.clear();
      invalidated.length = 0;
    },
    getQueryData: (queryKey) => cache.get(key(queryKey)),
    setQueryData(queryKey, next) {
      cache.set(key(queryKey), typeof next === 'function' ? next(cache.get(key(queryKey))) : next);
    },
    invalidateQueries({ queryKey }) {
      invalidated.push(queryKey[0]);
      return Promise.resolve();
    },
    cancelQueries: () => Promise.resolve(),
  };
}

export const queryClient = createQueryClient();
export const useQueryClient = () => queryClient;

export function useQuery(options) {
  return { options, data: queryClient.getQueryData(options.queryKey), isLoading: false };
}

export function useMutation(options) {
  const mutateAsync = async (variables) => {
    let context;
    try {
      context = await options.onMutate?.(variables);
      const data = await options.mutationFn(variables);
      await options.onSuccess?.(data, variables, context);
      return data;
    } catch (error) {
      await options.onError?.(error, variables, context);
      throw error;
    } finally {
      await options.onSettled?.();
    }
  };
  return { options, mutateAsync };
}
