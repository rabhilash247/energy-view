// Replaces web/src/lib/supabase.ts. Call connect(client) to act as a configured app,
// or connect(null) for the local preview with no backend.
export let supabase = null;
export let isSupabaseConfigured = false;

export function connect(client) {
  supabase = client;
  isSupabaseConfigured = Boolean(client);
}
