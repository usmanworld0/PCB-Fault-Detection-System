import { createClient, SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://ejlsltjncguqggajpmlt.supabase.co";
const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY || "";

let serverClient: SupabaseClient | null = null;

/** A separate client per request keeps user tokens isolated and applies RLS. */
export function getSupabaseForToken(token: string): SupabaseClient {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) throw new Error("NEXT_PUBLIC_SUPABASE_ANON_KEY is not configured on the web server.");
  return createClient(supabaseUrl, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function getSupabaseServer(): SupabaseClient {
  if (!serverClient) {
    serverClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return serverClient;
}
