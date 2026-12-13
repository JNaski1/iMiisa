import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const SIGNED_URL_TTL_SECONDS = 15 * 60;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_ROLES = ["owner", "parent", "viewer"] as const;
const ALLOWED_REACTIONS = ["❤️", "😍", "🥰", "😂"] as const;

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
const openAiApiKey = Deno.env.get("OPENAI_API_KEY");
const allowedOrigins = (Deno.env.get("IMIISA_ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (
  !supabaseUrl ||
  !serviceRoleKey ||
  !anonKey ||
  allowedOrigins.length === 0
) {
  throw new Error("Missing required iMiisa Edge Function environment variables.");
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type FamilyRole = (typeof ALLOWED_ROLES)[number];

type RequestContext = {
  client: SupabaseClient;
  userId: string;
  email: string;
};

class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function corsHeaders(origin: string | null) {
  const allowOrigin = origin && allowedOrigins.includes(origin)
    ? origin
    : allowedOrigins[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

function success(data: unknown, origin: string | null) {
  return jsonResponse({ data }, 200, origin);
}

function requireString(value: unknown, field: string, maxLength = 5000) {
  if (typeof value !== "string") throw new ApiError(400, "INVALID_INPUT", `${field} puuttuu.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new ApiError(400, "INVALID_INPUT", `${field} ei ole kelvollinen.`);
  }
  return trimmed;
}

function requireUuid(value: unknown, field: string) {
  const id = requireString(value, field, 36);
  if (!UUID_PATTERN.test(id)) throw new ApiError(400, "INVALID_INPUT", `${field} ei ole kelvollinen.`);
  return id;
}

function requireEmail(value: unknown) {
  const email = requireString(value, "Sähköposti", 320).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) {
    throw new ApiError(400, "INVALID_EMAIL", "Sähköpostiosoite ei ole kelvollinen.");
  }
  return email;
}

function requireRole(value: unknown) {
  const role = requireString(value, "Rooli", 16).toLowerCase();
  if (!ALLOWED_ROLES.includes(role as FamilyRole)) {
    throw new ApiError(400, "INVALID_ROLE", "Rooli ei ole kelvollinen.");
  }
  return role as FamilyRole;
}

function requireDate(value: unknown) {
  const date = requireString(value, "Päivämäärä", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new ApiError(400, "INVALID_DATE", "Päivämäärä ei ole kelvollinen.");
  }
  const parsed = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApiError(400, "INVALID_DATE", "Päivämäärä ei ole kelvollinen.");
  }
  return date;
}

function requireWrite(role: FamilyRole) {
  if (role === "viewer") {
    throw new ApiError(403, "READ_ONLY", "Roolillasi on vain katseluoikeus.");
  }
}

async function authenticate(request: Request): Promise<RequestContext> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    throw new ApiError(401, "AUTH_REQUIRED", "Kirjaudu uudelleen sisään.");
  }
  const token = authorization.slice("Bearer ".length).trim();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) {
    throw new ApiError(401, "INVALID_SESSION", "Kirjaudu uudelleen sisään.");
  }
  const email = data.user.email?.toLowerCase();
  if (!email) throw new ApiError(403, "EMAIL_REQUIRED", "Sähköpostiosoite puuttuu.");

  return {
    userId: data.user.id,
    email,
    client: createClient(supabaseUrl!, anonKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authorization } },
    }),
  };
}

async function requireFamilyRole(
  context: RequestContext,
  familyId: string,
  required: "member" | "editor" | "owner" = "member",
) {
  const { data, error } = await context.client
    .from("family_members")
    .select("role")
    .eq("family_id", familyId)
    .eq("user_id", context.userId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(403, "FAMILY_FORBIDDEN", "Sinulla ei ole pääsyä tähän perheeseen.");

  const role = data.role as FamilyRole;
  if (required === "owner" && role !== "owner") {
    throw new ApiError(403, "OWNER_REQUIRED", "Vain perheen Owner voi tehdä tämän.");
  }
  if (required === "editor") requireWrite(role);
  return role;
}

async function requireBaby(
  context: RequestContext,
  babyIdInput: unknown,
  required: "member" | "editor" = "member",
) {
  const babyId = requireUuid(babyIdInput, "babyId");
  const { data: baby, error } = await context.client
    .from("babies")
    .select("id, name, birth_date, family_id")
    .eq("id", babyId)
    .maybeSingle();
  if (error) throw error;
  if (!baby) throw new ApiError(403, "BABY_FORBIDDEN", "Sinulla ei ole pääsyä tähän lapseen.");
  const role = await requireFamilyRole(context, baby.family_id, required);
  return { baby, role, babyId };
}

async function assertBabyPhoto(
  context: RequestContext,
  photoId: unknown,
  babyId: string,
) {
  const id = requireUuid(photoId, "photoId");
  const { data, error } = await context.client
    .from("daily_photos")
    .select("id, baby_id, photo_path, photo_date")
    .eq("id", id)
    .eq("baby_id", babyId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(404, "PHOTO_NOT_FOUND", "Kuvaa ei löytynyt.");
  return data as { id: string; baby_id: string; photo_path: string; photo_date: string };
}

async function getContext(context: RequestContext, origin: string | null) {
  const [{ data: profile, error: profileError }, { data: memberships, error: membershipError }] =
    await Promise.all([
      context.client
        .from("profiles")
        .select("display_name")
        .eq("user_id", context.userId)
        .maybeSingle(),
      context.client
        .from("family_members")
        .select("family_id, role")
        .eq("user_id", context.userId)
        .eq("status", "active"),
    ]);
  if (profileError) throw profileError;
  if (membershipError) throw membershipError;

  const roleByFamily = new Map(
    (memberships ?? []).map((membership) => [membership.family_id as string, membership.role as FamilyRole]),
  );
  const familyIds = [...roleByFamily.keys()];
  if (familyIds.length === 0) {
    return success(
      {
        user: {
          id: context.userId,
          email: context.email,
          displayName: profile?.display_name ?? context.email.split("@")[0],
        },
        families: [],
      },
      origin,
    );
  }

  const [{ data: families, error: familyError }, { data: babies, error: babyError }] =
    await Promise.all([
      context.client
        .from("families")
        .select("id, name")
        .in("id", familyIds)
        .order("name"),
      context.client
        .from("babies")
        .select("id, family_id, name, birth_date")
        .in("family_id", familyIds)
        .order("created_at"),
    ]);
  if (familyError) throw familyError;
  if (babyError) throw babyError;

  return success(
    {
      user: {
        id: context.userId,
        email: context.email,
        displayName: profile?.display_name ?? context.email.split("@")[0],
      },
      families: (families ?? []).map((family) => ({
        id: family.id,
        name: family.name,
        role: roleByFamily.get(family.id),
        babies: (babies ?? [])
          .filter((baby) => baby.family_id === family.id)
          .map((baby) => ({
            id: baby.id,
            name: baby.name,
            birth_date: baby.birth_date,
          })),
      })),
    },
    origin,
  );
}

async function listMembers(
  context: RequestContext,
  body: Record<string, unknown>,
  origin: string | null,
) {
  const familyId = requireUuid(body.familyId, "familyId");
  await requireFamilyRole(context, familyId, "owner");
  const { data, error } = await admin
    .from("family_members")
    .select("id, user_id, invited_email, invited_name, role, status, invited_at, accepted_at")
    .eq("family_id", familyId)
    .order("invited_at");
  if (error) throw error;
  return success(data ?? [], origin);
}

async function inviteMember(
  context: RequestContext,
  body: Record<string, unknown>,
  origin: string | null,
) {
  const familyId = requireUuid(body.familyId, "familyId");
  await requireFamilyRole(context, familyId, "owner");
  const email = requireEmail(body.email);
  const invitedName = requireString(body.name, "Nimi", 120);
  const role = requireRole(body.role);

  const { data: existing, error: existingError } = await admin
    .from("family_members")
    .select(
      "id, user_id, invited_name, role, status, invited_at, accepted_at",
    )
    .eq("family_id", familyId)
    .eq("invited_email_norm", email)
    .maybeSingle();
  if (existingError) throw existingError;
  if (existing?.status === "active") {
    throw new ApiError(409, "MEMBER_EXISTS", "Käyttäjä kuuluu jo perheeseen.");
  }

  const { data: existingUserId, error: lookupError } = await admin.rpc(
    "find_auth_user_id_by_email",
    { target_email: email },
  );
  if (lookupError) throw lookupError;

  const { data: membership, error: insertError } = existing
    ? await admin
        .from("family_members")
        .update({
          user_id: existingUserId,
          invited_name: invitedName,
          role,
          status: existingUserId ? "active" : "pending",
          accepted_at: existingUserId ? new Date().toISOString() : null,
          invited_by: context.userId,
          invited_at: new Date().toISOString(),
        })
        .eq("id", existing.id)
        .select("id, user_id, invited_email, invited_name, role, status")
        .single()
    : await admin
        .from("family_members")
        .insert({
          family_id: familyId,
          user_id: existingUserId,
          invited_email: email,
          invited_name: invitedName,
          role,
          status: existingUserId ? "active" : "pending",
          accepted_at: existingUserId ? new Date().toISOString() : null,
          invited_by: context.userId,
        })
        .select("id, user_id, invited_email, invited_name, role, status")
        .single();
  if (insertError) throw insertError;

  const rollbackInvitation = async () => {
    if (!existing) {
      const { error } = await admin
        .from("family_members")
        .delete()
        .eq("id", membership.id);
      if (error) throw error;
      return;
    }
    const { error } = await admin
      .from("family_members")
      .update({
        user_id: existing.user_id,
        invited_name: existing.invited_name,
        role: existing.role,
        status: existing.status,
        invited_at: existing.invited_at,
        accepted_at: existing.accepted_at,
      })
      .eq("id", existing.id);
    if (error) throw error;
  };

  let emailSent = false;
  const redirectUrl = new URL(`${origin ?? allowedOrigins[0]}/`);
  redirectUrl.searchParams.set("auth_action", "invite");
  if (!existingUserId) {
    const redirectTo = redirectUrl.toString();
    const { error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { display_name: invitedName },
      redirectTo,
    });
    if (inviteError) {
      await rollbackInvitation();
      throw new ApiError(502, "INVITE_FAILED", "Kutsun lähettäminen epäonnistui.");
    }
    emailSent = true;
  } else if (!existing?.status || existing.status !== "active") {
    const publicAuth = createClient(supabaseUrl!, anonKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: loginLinkError } = await publicAuth.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: redirectUrl.toString(),
      },
    });
    if (loginLinkError) {
      await rollbackInvitation();
      throw new ApiError(502, "INVITE_FAILED", "Kirjautumislinkin lähettäminen epäonnistui.");
    }
    emailSent = true;
  }

  return success({ ...membership, emailSent }, origin);
}

async function updateMember(
  context: RequestContext,
  body: Record<string, unknown>,
  origin: string | null,
) {
  const familyId = requireUuid(body.familyId, "familyId");
  const memberId = requireUuid(body.memberId, "memberId");
  const role = requireRole(body.role);
  await requireFamilyRole(context, familyId, "owner");

  const { data: member, error: memberError } = await admin
    .from("family_members")
    .select("id, role")
    .eq("id", memberId)
    .eq("family_id", familyId)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!member) throw new ApiError(404, "MEMBER_NOT_FOUND", "Jäsentä ei löytynyt.");

  if (member.role === "owner" && role !== "owner") {
    const { count, error } = await admin
      .from("family_members")
      .select("id", { count: "exact", head: true })
      .eq("family_id", familyId)
      .eq("role", "owner")
      .eq("status", "active");
    if (error) throw error;
    if ((count ?? 0) <= 1) {
      throw new ApiError(409, "LAST_OWNER", "Perheessä pitää olla vähintään yksi Owner.");
    }
  }

  const { data, error } = await admin
    .from("family_members")
    .update({ role })
    .eq("id", memberId)
    .eq("family_id", familyId)
    .select("id, user_id, invited_email, invited_name, role, status")
    .single();
  if (error) throw error;
  return success(data, origin);
}

async function removeMember(
  context: RequestContext,
  body: Record<string, unknown>,
  origin: string | null,
) {
  const familyId = requireUuid(body.familyId, "familyId");
  const memberId = requireUuid(body.memberId, "memberId");
  await requireFamilyRole(context, familyId, "owner");

  const { data: member, error: memberError } = await admin
    .from("family_members")
    .select("id, user_id, role, status")
    .eq("id", memberId)
    .eq("family_id", familyId)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!member) throw new ApiError(404, "MEMBER_NOT_FOUND", "Jäsentä ei löytynyt.");
  if (member.user_id === context.userId) {
    throw new ApiError(409, "SELF_REMOVE_FORBIDDEN", "Et voi poistaa omaa jäsenyyttäsi.");
  }

  if (member.role === "owner" && member.status === "active") {
    const { count, error } = await admin
      .from("family_members")
      .select("id", { count: "exact", head: true })
      .eq("family_id", familyId)
      .eq("role", "owner")
      .eq("status", "active");
    if (error) throw error;
    if ((count ?? 0) <= 1) {
      throw new ApiError(409, "LAST_OWNER", "Perheessä pitää olla vähintään yksi Owner.");
    }
  }

  const { error } = await admin
    .from("family_members")
    .delete()
    .eq("id", memberId)
    .eq("family_id", familyId);
  if (error) throw error;
  return success({ id: memberId }, origin);
}

async function createBaby(
  context: RequestContext,
  body: Record<string, unknown>,
  origin: string | null,
) {
  const familyId = requireUuid(body.familyId, "familyId");
  await requireFamilyRole(context, familyId, "owner");
  const name = requireString(body.name, "Nimi", 120);
  const birthDate = body.birthDate === "" || body.birthDate === null || body.birthDate === undefined
    ? null
    : requireDate(body.birthDate);
  const { data, error } = await context.client
    .from("babies")
    .insert({ family_id: familyId, name, birth_date: birthDate })
    .select("id, family_id, name, birth_date")
    .single();
  if (error) throw error;
  return success(data, origin);
}

function requireOpenAiKey() {
  if (!openAiApiKey) {
    throw new ApiError(503, "AI_UNAVAILABLE", "Päivämerkinnän käsittely ei ole juuri nyt käytössä.");
  }
  return openAiApiKey;
}

async function transcribeAudio(formData: FormData, origin: string | null) {
  const file = formData.get("file");
  if (!(file instanceof File) || !file.type.startsWith("audio/")) {
    throw new ApiError(400, "INVALID_AUDIO", "Valitse äänitallenne.");
  }
  if (file.size <= 0 || file.size > MAX_AUDIO_BYTES) {
    throw new ApiError(400, "AUDIO_TOO_LARGE", "Äänitiedosto on liian suuri. Enimmäiskoko on 25 Mt.");
  }
  const providerBody = new FormData();
  providerBody.set("file", file, file.name || "recording.webm");
  providerBody.set("model", "gpt-transcribe");
  providerBody.set("languages[]", "fi");
  providerBody.set("response_format", "json");
  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${requireOpenAiKey()}` },
    body: providerBody,
  });
  if (!response.ok) {
    console.error("OpenAI transcription failed", response.status);
    throw new ApiError(502, "AI_SERVICE_ERROR", "Päivämerkinnän käsittely epäonnistui. Tekstiä ei poistettu.");
  }
  const result = await response.json();
  const transcript = typeof result.text === "string" ? result.text.trim() : "";
  if (!transcript) throw new ApiError(502, "AI_SERVICE_ERROR", "Palvelu ei tuottanut tekstiä.");
  return success({ transcript }, origin);
}

function responseOutputText(result: unknown) {
  if (typeof result !== "object" || result === null) return "";
  if ("output_text" in result && typeof result.output_text === "string") {
    return result.output_text.trim();
  }
  const output = "output" in result && Array.isArray(result.output) ? result.output : [];
  const texts: string[] = [];
  for (const item of output) {
    if (typeof item !== "object" || item === null || !("content" in item) || !Array.isArray(item.content)) {
      continue;
    }
    for (const content of item.content) {
      if (
        typeof content === "object" &&
        content !== null &&
        "type" in content &&
        content.type === "output_text" &&
        "text" in content &&
        typeof content.text === "string"
      ) {
        texts.push(content.text);
      }
    }
  }
  return texts.join("\n").trim();
}

async function summarizeDiaryTranscript(input: unknown, origin: string | null) {
  const transcript = requireString(input, "Sanelu", 12000);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requireOpenAiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-6.1-terra",
      reasoning: { effort: "none" },
      max_output_tokens: 400,
      instructions: [
        "Muotoile käyttäjän antamasta suomenkielisestä päiväsanelusta lyhyt lämpimän neutraali päiväkirjamerkintä.",
        "Käytä 2–3 virkettä. Säilytä nimet, olennaiset tapahtumat ja merkitykselliset yksityiskohdat.",
        "Poista toistot ja puhekielen täytesanat. Älä keksi tapahtumia, tunteita, syitä tai lääketieteellisiä tulkintoja.",
        "Palauta vain päiväkirjamerkintä ilman otsikkoa tai muuta johdantoa.",
      ].join(" "),
      input: transcript,
    }),
  });
  if (!response.ok) {
    console.error("OpenAI summary failed", response.status);
    throw new ApiError(502, "AI_SERVICE_ERROR", "Päivämerkinnän tiivistys epäonnistui. Alkuperäinen teksti säilyy.");
  }
  const result = await response.json();
  const summary = responseOutputText(result);
  if (!summary) {
    throw new ApiError(502, "AI_SERVICE_ERROR", "Päivämerkintää ei saatu luotua. Alkuperäinen teksti säilyy.");
  }
  return success({ entryText: summary }, origin);
}

async function ownedPhotoIds(
  context: RequestContext,
  input: unknown,
  babyId: string,
) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 500) return [];
  const ids = input.map((id) => requireUuid(id, "photoId"));
  const { data, error } = await context.client
    .from("daily_photos")
    .select("id")
    .eq("baby_id", babyId)
    .in("id", ids);
  if (error) throw error;
  return (data ?? []).map((row) => String(row.id));
}

async function handleBabyOperation(
  context: RequestContext,
  operation: string,
  body: Record<string, unknown>,
  origin: string | null,
) {
  const required = [
    "set-favorite",
    "set-memory",
    "save-day-entry",
    "delete-day-entry",
    "summarize-day-entry",
    "delete-photo",
  ].includes(operation)
    ? "editor"
    : "member";
  const { babyId } = await requireBaby(context, body.babyId, required);

  switch (operation) {
    case "list-photos": {
      const { data, error } = await context.client
        .from("daily_photos")
        .select("id, baby_id, photo_date, photo_path, is_favorite, memory_caption")
        .eq("baby_id", babyId)
        .order("photo_date", { ascending: false });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "photo-url": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const variant = body.variant === "thumb" ? "thumb" : "full";
      const options = variant === "thumb"
        ? { transform: { width: 560, resize: "contain" as const, quality: 72 } }
        : undefined;
      const { data, error } = await context.client.storage
        .from("daily-photos")
        .createSignedUrl(photo.photo_path, SIGNED_URL_TTL_SECONDS, options);
      if (error) throw error;
      if (!data?.signedUrl) throw new ApiError(500, "URL_CREATION_FAILED", "Kuvan osoitetta ei voitu luoda.");
      return success({ url: data.signedUrl }, origin);
    }
    case "set-favorite": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const value = body.value === true;
      const { data, error } = await context.client
        .from("daily_photos")
        .update({ is_favorite: value })
        .eq("id", photo.id)
        .eq("baby_id", babyId)
        .select("id, is_favorite")
        .single();
      if (error) throw error;
      return success(data, origin);
    }
    case "set-memory": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const value = body.memoryLabel === null
        ? null
        : requireString(body.memoryLabel, "Muisto", 120);
      const { data, error } = await context.client
        .from("daily_photos")
        .update({ memory_caption: value })
        .eq("id", photo.id)
        .eq("baby_id", babyId)
        .select("id, memory_caption")
        .single();
      if (error) throw error;
      return success(data, origin);
    }
    case "list-day-entries": {
      const { data, error } = await context.client
        .from("daily_journal_entries")
        .select("id, photo_id, entry_date, original_transcript, entry_text")
        .eq("baby_id", babyId)
        .order("entry_date", { ascending: false });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "summarize-day-entry":
      return await summarizeDiaryTranscript(body.originalTranscript, origin);
    case "save-day-entry": {
      const entryDate = requireDate(body.entryDate);
      const originalTranscript = requireString(body.originalTranscript, "Alkuperäinen teksti", 12000);
      const entryText = requireString(body.entryText, "Päivämerkintä", 5000);
      const photoId = body.photoId === null || body.photoId === undefined || body.photoId === ""
        ? null
        : requireUuid(body.photoId, "photoId");
      if (photoId) {
        const photo = await assertBabyPhoto(context, photoId, babyId);
        if (photo.photo_date !== entryDate) {
          throw new ApiError(400, "INVALID_PHOTO_DATE", "Kuva ja päivämerkintä kuuluvat eri päiville.");
        }
      }
      const { data: existing, error: findError } = await context.client
        .from("daily_journal_entries")
        .select("id")
        .eq("baby_id", babyId)
        .eq("entry_date", entryDate)
        .maybeSingle();
      if (findError) throw findError;
      if (existing && body.replaceExisting !== true) {
        throw new ApiError(409, "ENTRY_EXISTS", "Päivälle on jo päivämerkintä. Vahvista korvaaminen.");
      }
      const { data, error } = await context.client
        .from("daily_journal_entries")
        .upsert(
          {
            baby_id: babyId,
            photo_id: photoId,
            entry_date: entryDate,
            original_transcript: originalTranscript,
            entry_text: entryText,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "baby_id,entry_date" },
        )
        .select("id, photo_id, entry_date, original_transcript, entry_text")
        .single();
      if (error) throw error;
      return success(data, origin);
    }
    case "delete-day-entry": {
      const entryId = requireUuid(body.entryId, "entryId");
      const { data, error } = await context.client
        .from("daily_journal_entries")
        .delete()
        .eq("id", entryId)
        .eq("baby_id", babyId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new ApiError(404, "ENTRY_NOT_FOUND", "Päivämerkintää ei löytynyt.");
      return success({ id: data.id }, origin);
    }
    case "list-reactions": {
      const photoIds = await ownedPhotoIds(context, body.photoIds, babyId);
      if (photoIds.length === 0) return success([], origin);
      const { data, error } = await context.client
        .from("photo_reactions")
        .select("id, photo_id, emoji, created_by")
        .eq("baby_id", babyId)
        .in("photo_id", photoIds);
      if (error) throw error;
      const reactionRows = data ?? [];
      const userIds = [...new Set(
        reactionRows
          .map((reaction) => reaction.created_by)
          .filter((userId): userId is string => typeof userId === "string"),
      )];
      const { data: profiles, error: profileError } = userIds.length === 0
        ? { data: [], error: null }
        : await admin
            .from("profiles")
            .select("user_id, display_name")
            .in("user_id", userIds);
      if (profileError) throw profileError;
      const nameByUser = new Map(
        (profiles ?? []).map((profile) => [profile.user_id, profile.display_name]),
      );
      return success(
        reactionRows.map((reaction) => ({
          ...reaction,
          reactor_name: reaction.created_by
            ? nameByUser.get(reaction.created_by) ?? "Perheen jäsen"
            : "Perheen jäsen",
        })),
        origin,
      );
    }
    case "toggle-reaction": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const emoji = requireString(body.emoji, "Reaktio", 8);
      if (!ALLOWED_REACTIONS.includes(emoji as (typeof ALLOWED_REACTIONS)[number])) {
        throw new ApiError(400, "INVALID_REACTION", "Reaktio ei ole kelvollinen.");
      }
      const { data: existing, error: findError } = await context.client
        .from("photo_reactions")
        .select("id")
        .eq("photo_id", photo.id)
        .eq("baby_id", babyId)
        .eq("emoji", emoji)
        .eq("created_by", context.userId)
        .maybeSingle();
      if (findError) throw findError;
      if (existing) {
        const { error } = await context.client
          .from("photo_reactions")
          .delete()
          .eq("id", existing.id)
          .eq("baby_id", babyId)
          .eq("created_by", context.userId);
        if (error) throw error;
      } else {
        const { error } = await context.client
          .from("photo_reactions")
          .insert({
            photo_id: photo.id,
            baby_id: babyId,
            emoji,
            created_by: context.userId,
          });
        if (error) throw error;
      }
      return await handleBabyOperation(
        context,
        "list-reactions",
        { babyId, photoIds: [photo.id] },
        origin,
      );
    }
    case "comment-counts": {
      const photoIds = await ownedPhotoIds(context, body.photoIds, babyId);
      if (photoIds.length === 0) return success({}, origin);
      const { data, error } = await context.client
        .from("photo_comments")
        .select("photo_id")
        .eq("baby_id", babyId)
        .in("photo_id", photoIds);
      if (error) throw error;
      const counts: Record<string, number> = {};
      for (const id of photoIds) counts[id] = 0;
      for (const row of data ?? []) counts[row.photo_id] = (counts[row.photo_id] ?? 0) + 1;
      return success(counts, origin);
    }
    case "list-comments": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const { data, error } = await context.client
        .from("photo_comments")
        .select("id, photo_id, body, created_at, author_name, created_by")
        .eq("photo_id", photo.id)
        .eq("baby_id", babyId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "add-comment": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const comment = requireString(body.body, "Kommentti", 5000);
      const { data, error } = await context.client
        .from("photo_comments")
        .insert({
          photo_id: photo.id,
          baby_id: babyId,
          body: comment,
          created_by: context.userId,
        })
        .select("id, photo_id, body, created_at, author_name, created_by")
        .single();
      if (error) throw error;
      return success(data, origin);
    }
    case "update-comment": {
      await assertBabyPhoto(context, body.photoId, babyId);
      const commentId = requireUuid(body.commentId, "commentId");
      const comment = requireString(body.body, "Kommentti", 5000);
      const { data, error } = await context.client
        .from("photo_comments")
        .update({ body: comment })
        .eq("id", commentId)
        .eq("photo_id", body.photoId)
        .eq("baby_id", babyId)
        .eq("created_by", context.userId)
        .select("id, photo_id, body, created_at, author_name, created_by")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new ApiError(404, "COMMENT_NOT_FOUND", "Kommenttia ei löytynyt.");
      return success(data, origin);
    }
    case "delete-comment": {
      await assertBabyPhoto(context, body.photoId, babyId);
      const commentId = requireUuid(body.commentId, "commentId");
      const { data, error } = await context.client
        .from("photo_comments")
        .delete()
        .eq("id", commentId)
        .eq("photo_id", body.photoId)
        .eq("baby_id", babyId)
        .eq("created_by", context.userId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new ApiError(404, "COMMENT_NOT_FOUND", "Kommenttia ei löytynyt.");
      return success({ id: data.id }, origin);
    }
    case "delete-photo": {
      const photo = await assertBabyPhoto(context, body.photoId, babyId);
      const pathName = photo.photo_path.split("/").pop() ?? photo.id;
      const quarantinePath = `${babyId}/.trash/${photo.id}-${pathName}`;
      const { error: moveError } = await admin.storage
        .from("daily-photos")
        .move(photo.photo_path, quarantinePath);
      if (moveError) throw moveError;
      const { data, error } = await context.client
        .from("daily_photos")
        .delete()
        .eq("id", photo.id)
        .eq("baby_id", babyId)
        .select("id")
        .single();
      if (error) {
        const { error: restoreError } = await admin.storage
          .from("daily-photos")
          .move(quarantinePath, photo.photo_path);
        if (restoreError) {
          console.error("Photo restore after database failure failed", {
            photoId: photo.id,
            quarantinePath,
            restoreError: restoreError.message,
          });
        }
        throw error;
      }
      const { error: storageError } = await admin.storage
        .from("daily-photos")
        .remove([quarantinePath]);
      if (storageError) {
        console.error("Photo cleanup failed", storageError.message);
        return success({ id: data.id, storageCleanupPending: true }, origin);
      }
      return success({ id: data.id, storageCleanupPending: false }, origin);
    }
    default:
      throw new ApiError(400, "UNKNOWN_OPERATION", "Tuntematon pyyntö.");
  }
}

async function handleUpload(
  context: RequestContext,
  formData: FormData,
  origin: string | null,
) {
  const { babyId } = await requireBaby(context, formData.get("babyId"), "editor");
  const date = requireDate(formData.get("photoDate"));
  const file = formData.get("file");
  if (!(file instanceof File) || !file.type.startsWith("image/")) {
    throw new ApiError(400, "INVALID_IMAGE", "Valitse kuvatiedosto.");
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(400, "IMAGE_TOO_LARGE", "Kuva on liian suuri. Enimmäiskoko on 25 Mt.");
  }
  const extensionByType: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/heic": "heic",
    "image/heif": "heif",
    "image/gif": "gif",
  };
  const extension = extensionByType[file.type];
  if (!extension) throw new ApiError(400, "INVALID_IMAGE_TYPE", "Kuvatiedostotyyppiä ei tueta.");
  const path = `${babyId}/${date}-${crypto.randomUUID()}.${extension}`;
  const { data: previous, error: previousError } = await context.client
    .from("daily_photos")
    .select("photo_path")
    .eq("baby_id", babyId)
    .eq("photo_date", date)
    .maybeSingle();
  if (previousError) throw previousError;

  const { error: uploadError } = await admin.storage
    .from("daily-photos")
    .upload(path, file, { contentType: file.type, upsert: false });
  if (uploadError) throw uploadError;

  const { data, error } = await admin
    .from("daily_photos")
    .upsert(
      { baby_id: babyId, photo_date: date, photo_path: path, photo_url: path },
      { onConflict: "baby_id,photo_date" },
    )
    .select("id, baby_id, photo_date, photo_path, is_favorite, memory_caption")
    .single();
  if (error) {
    const { error: cleanupError } = await admin.storage
      .from("daily-photos")
      .remove([path]);
    if (cleanupError) console.error("Uploaded photo cleanup failed", cleanupError.message);
    throw error;
  }

  if (previous?.photo_path && previous.photo_path !== path) {
    const { error: cleanupError } = await admin.storage
      .from("daily-photos")
      .remove([previous.photo_path]);
    if (cleanupError) console.error("Old photo cleanup failed", cleanupError.message);
  }
  return success(data, origin);
}

async function handleOperation(
  operation: string,
  body: Record<string, unknown>,
  context: RequestContext,
  origin: string | null,
) {
  if (operation === "get-context") return await getContext(context, origin);
  if (operation === "list-family-members") return await listMembers(context, body, origin);
  if (operation === "invite-family-member") return await inviteMember(context, body, origin);
  if (operation === "update-family-member") return await updateMember(context, body, origin);
  if (operation === "remove-family-member") return await removeMember(context, body, origin);
  if (operation === "create-baby") return await createBaby(context, body, origin);
  if (operation === "create-family") {
    const name = requireString(body.name, "Perheen nimi", 120);
    const { data, error } = await context.client.rpc("create_family_for_current_user", {
      family_name: name,
    });
    if (error) throw error;
    return success(data, origin);
  }
  if (operation === "update-profile") {
    const displayName = requireString(body.displayName, "Nimi", 120);
    const { data, error } = await context.client
      .from("profiles")
      .update({ display_name: displayName, updated_at: new Date().toISOString() })
      .eq("user_id", context.userId)
      .select("display_name")
      .single();
    if (error) throw error;
    return success(data, origin);
  }
  return await handleBabyOperation(context, operation, body, origin);
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins.includes(origin)) {
    return jsonResponse(
      { error: { code: "ORIGIN_FORBIDDEN", message: "Pyynnön alkuperä ei ole sallittu." } },
      403,
      origin,
    );
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method !== "POST") {
    return jsonResponse(
      { error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } },
      405,
      origin,
    );
  }

  try {
    const context = await authenticate(request);
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const operation = formData.get("operation");
      if (operation === "transcribe-diary-audio") {
        await requireBaby(context, formData.get("babyId"), "editor");
        return await transcribeAudio(formData, origin);
      }
      if (operation === "upload-photo") {
        return await handleUpload(context, formData, origin);
      }
      throw new ApiError(400, "UNKNOWN_OPERATION", "Tuntematon pyyntö.");
    }

    const body = await request.json() as Record<string, unknown>;
    const operation = requireString(body.operation, "operation", 64);
    return await handleOperation(operation, body, context, origin);
  } catch (error) {
    if (error instanceof ApiError) {
      return jsonResponse(
        { error: { code: error.code, message: error.message } },
        error.status,
        origin,
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error("imiisa-api request failed", message);
    return jsonResponse(
      { error: { code: "INTERNAL_ERROR", message: "Pyyntö epäonnistui. Yritä uudelleen." } },
      500,
      origin,
    );
  }
});
