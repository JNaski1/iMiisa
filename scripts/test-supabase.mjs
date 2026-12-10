import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.VITE_SUPABASE_URL;
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Aseta VITE_SUPABASE_URL ja VITE_SUPABASE_ANON_KEY testikomentoon.",
  );
}

const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const nonExistentId = "00000000-0000-4000-8000-000000000000";

async function expectDenied(label, operation) {
  const { data, error } = await operation();
  if (!error) throw new Error(`${label}: anon access unexpectedly succeeded`);
  console.log(`${label}: denied (${error.code ?? error.message})`, data);
}

async function expectNoObjects(label, operation) {
  const { data, error } = await operation();
  if (error || !Array.isArray(data) || data.length !== 0) {
    throw new Error(`${label}: anon list exposed objects or returned an unexpected error`);
  }
  console.log(`${label}: no objects exposed`);
}

await expectDenied(
  "families select",
  () => supabase.from("families").select("id").limit(1),
);
await expectDenied(
  "family members select",
  () => supabase.from("family_members").select("id").limit(1),
);
await expectDenied(
  "babies select",
  () => supabase.from("babies").select("id").limit(1),
);
await expectDenied(
  "daily photos select",
  () => supabase.from("daily_photos").select("id").limit(1),
);
await expectDenied(
  "photo reactions select",
  () => supabase.from("photo_reactions").select("id").limit(1),
);
await expectDenied(
  "events select",
  () => supabase.from("events").select("id").limit(1),
);
await expectDenied(
  "daily photos update",
  () => supabase.from("daily_photos").update({ is_favorite: true }).eq("id", nonExistentId),
);
await expectDenied(
  "photo comments update",
  () => supabase.from("photo_comments").update({ body: "blocked" }).eq("id", nonExistentId),
);
await expectDenied(
  "events delete",
  () => supabase.from("events").delete().eq("id", nonExistentId),
);
await expectNoObjects(
  "Storage object list",
  () => supabase.storage.from("daily-photos").list(""),
);
await expectDenied(
  "Storage signed URL",
  () => supabase.storage.from("daily-photos").createSignedUrl("private-test.jpg", 60),
);
await expectDenied(
  "Storage upload",
  () => supabase.storage.from("daily-photos").upload(
    `${crypto.randomUUID()}.txt`,
    "must-not-upload",
    { contentType: "text/plain" },
  ),
);

const response = await fetch(`${supabaseUrl}/functions/v1/imiisa-api`, {
  method: "POST",
  headers: {
    apikey: supabaseAnonKey,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ operation: "get-context" }),
});
if (response.status !== 401) {
  throw new Error(`imiisa-api protected route: expected 401, received ${response.status}`);
}
console.log("imiisa-api protected route: denied without Supabase Auth");
