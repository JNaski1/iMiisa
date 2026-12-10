import { createClient } from "@supabase/supabase-js";

const supabaseUrl =
  process.env.SUPABASE_URL ??
  process.env.VITE_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const siteUrl = process.env.IMIISA_SITE_URL;

if (!supabaseUrl || !serviceRoleKey || !siteUrl) {
  console.error(
    "Aseta SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY ja IMIISA_SITE_URL ennen skriptin ajoa.",
  );
  process.exit(1);
}

const members = [
  { email: "jussi.naski@outlook.com", name: "Jussi" },
  { email: "cecilia_laitinen@hotmail.com", name: "Cecilia" },
  { email: "svetlana.laitinen@icloud.com", name: "Svetlana" },
  { email: "elina.naski@outlook.com", name: "Elina" },
];

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: family, error: familyError } = await admin
  .from("families")
  .select("id")
  .eq("external_key", "production-naski-laitinen")
  .maybeSingle();
if (familyError) throw familyError;
if (!family) {
  throw new Error("KVH-migraatiot pitää ajaa ennen kutsujen lähettämistä.");
}

for (const member of members) {
  const { data: users, error: listError } = await admin.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });
  if (listError) throw listError;
  const existingUser = users.users.find(
    (user) => user.email?.toLowerCase() === member.email.toLowerCase(),
  );

  if (existingUser) {
    console.log(`${member.name}: Auth-käyttäjä on jo olemassa, kutsua ei lähetetty uudelleen.`);
    continue;
  }

  const { error: inviteError } = await admin.auth.admin.inviteUserByEmail(
    member.email,
    {
      data: { display_name: member.name },
      redirectTo: `${siteUrl.replace(/\/$/, "")}/?auth_action=invite`,
    },
  );
  if (inviteError) throw inviteError;
  console.log(`${member.name}: kutsu lähetetty.`);
}
