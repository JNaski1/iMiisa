import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";

const configSource = fs.readFileSync(new URL("../src/lib/supabase.ts", import.meta.url), "utf8");
const supabaseUrl = configSource.match(/supabaseUrl\s*=\s*"([^"]+)"/)?.[1];
const supabaseAnonKey = configSource.match(/supabaseAnonKey\s*=\s*"([^"]+)"/)?.[1];
if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Supabase public configuration could not be read.");
}

const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false },
});
const nonExistentId = "00000000-0000-4000-8000-000000000000";

async function expectDenied(label, operation) {
  const { data, error } = await operation();
  if (!error) {
    throw new Error(`${label}: anon access unexpectedly succeeded`);
  }
  console.log(`${label}: denied (${error.code ?? error.message})`, data);
}

async function expectNoObjects(label, operation) {
  const { data, error } = await operation();
  if (error || !Array.isArray(data) || data.length !== 0) {
    throw new Error(`${label}: anon list exposed objects or returned an unexpected error`);
  }
  console.log(`${label}: no objects exposed`);
}

async function expectSafeStorageNoop(label, operation) {
  const { error, data } = await operation();
  if (error || !Array.isArray(data) || data.length !== 0) {
    throw new Error(`${label}: unexpected Storage delete response`);
  }
  console.log(`${label}: safe no-op for missing object`);
}

async function run() {
  await expectDenied(
    "daily_photos select",
    () => supabase.from("daily_photos").select("id").limit(1),
  );
  await expectDenied(
    "photo_reactions select",
    () => supabase.from("photo_reactions").select("id").limit(1),
  );
  await expectDenied(
    "events select",
    () => supabase.from("events").select("id").limit(1),
  );
  await expectDenied(
    "babies select",
    () => supabase.from("babies").select("id").limit(1),
  );
  await expectDenied(
    "daily_photos update",
    () => supabase.from("daily_photos").update({ is_favorite: true }).eq("id", nonExistentId),
  );
  await expectDenied(
    "daily_photos delete",
    () => supabase.from("daily_photos").delete().eq("id", nonExistentId),
  );
  await expectDenied(
    "photo_comments update",
    () => supabase.from("photo_comments").update({ body: "blocked" }).eq("id", nonExistentId),
  );
  await expectDenied(
    "photo_comments delete",
    () => supabase.from("photo_comments").delete().eq("id", nonExistentId),
  );
  await expectDenied(
    "photo_reactions delete",
    () => supabase.from("photo_reactions").delete().eq("id", nonExistentId),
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
      `security-test-${Date.now()}.txt`,
      "must-not-upload",
      { contentType: "text/plain" },
    ),
  );
  await expectSafeStorageNoop(
    "Storage delete",
    () => supabase.storage.from("daily-photos").remove(["security-test-does-not-exist.jpg"]),
  );

  const response = await fetch(`${supabaseUrl}/functions/v1/imiisa-api`, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ operation: "list-photos" }),
  });
  if (response.status !== 401) {
    throw new Error(`imiisa-api protected route: expected 401, received ${response.status}`);
  }
  console.log("imiisa-api protected route: denied without a verified session");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
