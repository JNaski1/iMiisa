import { createClient } from "@supabase/supabase-js";
import { getAuthCallbackFromUrl } from "./authCallback";

export const supabaseUrl =
  import.meta.env.VITE_SUPABASE_URL ??
  "https://oygrthqnxgfjcennlrgl.supabase.co";

export const supabaseAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im95Z3J0aHFueGdmamNlbm5scmdsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE2MjU3ODcsImV4cCI6MjA5NzIwMTc4N30.Ta4tEtsoL0dJXwL7AavGqKcYestFKaSvqzr9-WjhOUI";

export const initialAuthCallback = getAuthCallbackFromUrl(
  new URL(window.location.href),
);

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
