// Replaces the supabase-js import inside the edge functions.
export function createClient(url, key, options) {
  return globalThis.__fakeDb.client(options?.global?.headers?.Authorization);
}
