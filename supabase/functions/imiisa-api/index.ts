import { createClient } from "npm:@supabase/supabase-js@2";
import { hash } from "npm:bcryptjs@3";

const SESSION_TTL_SECONDS = 12 * 60 * 60;
const SIGNED_URL_TTL_SECONDS = 15 * 60;
const LOGIN_WINDOW_MINUTES = 15;
const MAX_LOGIN_ATTEMPTS_PER_BABY = 20;
const MAX_LOGIN_ATTEMPTS_PER_CLIENT = 30;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const sessionSecret = Deno.env.get("IMIISA_SESSION_SECRET");
const pinRotationSecret = Deno.env.get("IMIISA_PIN_ROTATION_SECRET");
const openAiApiKey = Deno.env.get("OPENAI_API_KEY");
const allowedOrigins = (Deno.env.get("IMIISA_ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

if (
  !supabaseUrl ||
  !serviceRoleKey ||
  !sessionSecret ||
  new TextEncoder().encode(sessionSecret).byteLength < 32 ||
  !pinRotationSecret ||
  new TextEncoder().encode(pinRotationSecret).byteLength < 32 ||
  allowedOrigins.length === 0
) {
  throw new Error("Missing required iMiisa Edge Function environment variables.");
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type SessionPayload = {
  v: 1;
  babyId: string;
  authVersion: number;
  iat: number;
  exp: number;
};

class ApiError extends Error {
  status: number;
  code: string;

  constructor(
    status: number,
    code: string,
    message: string,
  ) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function corsHeaders(origin: string | null) {
  const allowOrigin =
    allowedOrigins.length === 0 || (origin !== null && allowedOrigins.includes(origin))
      ? origin ?? "*"
      : allowedOrigins[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-imiisa-session",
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

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlToBytes(value: string) {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function importHmacKey() {
  return await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signSession(babyId: string, authVersion: number) {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    v: 1,
    babyId,
    authVersion,
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  const encodedHeader = bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const encodedPayload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const unsigned = `${encodedHeader}.${encodedPayload}`;
  const signature = await crypto.subtle.sign("HMAC", await importHmacKey(), new TextEncoder().encode(unsigned));
  return {
    token: `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

async function verifySession(token: string | null): Promise<SessionPayload> {
  if (!token) throw new ApiError(401, "SESSION_REQUIRED", "Kirjaudu uudelleen sisään.");
  const parts = token.split(".");
  if (parts.length !== 3) throw new ApiError(401, "INVALID_SESSION", "Kirjaudu uudelleen sisään.");

  let payload: SessionPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]))) as SessionPayload;
  } catch {
    throw new ApiError(401, "INVALID_SESSION", "Kirjaudu uudelleen sisään.");
  }

  const validSignature = await crypto.subtle.verify(
    "HMAC",
    await importHmacKey(),
    base64UrlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  const now = Math.floor(Date.now() / 1000);
  if (
    !validSignature ||
    payload.v !== 1 ||
    !UUID_PATTERN.test(payload.babyId) ||
    payload.exp <= now ||
    payload.iat > now + 60 ||
    !Number.isInteger(payload.authVersion)
  ) {
    throw new ApiError(401, "INVALID_SESSION", "Kirjaudu uudelleen sisään.");
  }
  const { data: baby, error } = await admin
    .from("babies")
    .select("id, auth_version")
    .eq("id", payload.babyId)
    .maybeSingle();
  if (error) throw error;
  if (!baby || baby.auth_version !== payload.authVersion) {
    throw new ApiError(401, "SESSION_REVOKED", "Istunto on vanhentunut. Kirjaudu uudelleen.");
  }
  return payload;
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

async function assertBabyPhoto(photoId: unknown, babyId: string) {
  const id = requireUuid(photoId, "photoId");
  const { data, error } = await admin
    .from("daily_photos")
    .select("id, baby_id, photo_path, photo_date")
    .eq("id", id)
    .eq("baby_id", babyId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(404, "PHOTO_NOT_FOUND", "Kuvaa ei löytynyt.");
  return data as { id: string; baby_id: string; photo_path: string; photo_date: string };
}

function requireOpenAiKey() {
  if (!openAiApiKey) {
    throw new ApiError(503, "AI_UNAVAILABLE", "Päivämerkinnän käsittely ei ole juuri nyt käytössä.");
  }
  return openAiApiKey;
}

async function requireOpenAiTranscript(response: Response) {
  if (!response.ok) {
    console.error("OpenAI request failed", response.status);
    throw new ApiError(502, "AI_SERVICE_ERROR", "Päivämerkinnän käsittely epäonnistui. Tekstiä ei poistettu.");
  }
  const result = await response.json();
  const value = typeof result.text === "string" ? result.text.trim() : "";
  if (!value) throw new ApiError(502, "AI_SERVICE_ERROR", "Palvelu ei tuottanut tekstiä.");
  return value;
}

function responseOutputText(result: unknown) {
  if (typeof result !== "object" || result === null) return "";
  const direct = "output_text" in result
    ? result.output_text
    : undefined;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const output = "output" in result && Array.isArray(result.output)
    ? result.output
    : [];
  const texts: string[] = [];
  for (const item of output) {
    if (typeof item !== "object" || item === null || !("content" in item) || !Array.isArray(item.content)) continue;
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
  const transcript = await requireOpenAiTranscript(response);
  return success({ transcript }, origin);
}

async function summarizeDiaryTranscript(transcriptInput: unknown, origin: string | null) {
  const transcript = requireString(transcriptInput, "Sanelu", 12000);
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

async function ownedPhotoIds(input: unknown, babyId: string) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 500) {
    return [];
  }
  const ids = input.map((id) => requireUuid(id, "photoId"));
  const { data, error } = await admin
    .from("daily_photos")
    .select("id")
    .eq("baby_id", babyId)
    .in("id", ids);
  if (error) throw error;
  return (data ?? []).map((row) => String(row.id));
}

async function loginAttemptKey(request: Request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("cf-connecting-ip") ||
    "unknown";
  const encoded = new TextEncoder().encode(`${sessionSecret}:${ip}`);
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoded)));
}

async function consumeLoginAttempt(babyId: string, attemptKeyHash: string) {
  const { data: allowed, error } = await admin.rpc("consume_baby_login_attempt", {
    target_baby_id: babyId,
    target_attempt_key_hash: attemptKeyHash,
    max_baby_attempts: MAX_LOGIN_ATTEMPTS_PER_BABY,
    max_client_attempts: MAX_LOGIN_ATTEMPTS_PER_CLIENT,
    window_minutes: LOGIN_WINDOW_MINUTES,
  });
  if (error) throw error;
  if (!allowed) {
    throw new ApiError(429, "LOGIN_RATE_LIMITED", "Liian monta kirjautumisyritystä. Yritä hetken kuluttua.");
  }
}

async function handleLogin(request: Request, body: Record<string, unknown>, origin: string | null) {
  const babyId = requireUuid(body.babyId, "babyId");
  const pin = requireString(body.pin, "PIN", 32);
  const { data: baby, error: babyError } = await admin
    .from("babies")
    .select("id, name, auth_version")
    .eq("id", babyId)
    .maybeSingle();
  if (babyError) throw babyError;
  if (!baby) throw new ApiError(401, "INVALID_PIN", "Väärä PIN.");

  const attemptKeyHash = await loginAttemptKey(request);
  await consumeLoginAttempt(babyId, attemptKeyHash);

  const { data: valid, error } = await admin.rpc("verify_baby_pin", {
    target_baby_id: babyId,
    candidate_pin: pin,
  });
  if (error) throw error;
  if (!valid) {
    throw new ApiError(401, "INVALID_PIN", "Väärä PIN.");
  }

  const session = await signSession(babyId, baby.auth_version);
  return success({ baby: { id: baby.id, name: baby.name }, ...session }, origin);
}

function rotationSecretMatches(request: Request) {
  const candidate = request.headers.get("x-imiisa-rotation-secret");
  if (!candidate) return false;
  const expected = new TextEncoder().encode(pinRotationSecret);
  const actual = new TextEncoder().encode(candidate);
  if (expected.length !== actual.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ actual[i];
  return difference === 0;
}

async function rotatePin(request: Request, body: Record<string, unknown>, origin: string | null) {
  if (!rotationSecretMatches(request)) {
    throw new ApiError(401, "ROTATION_UNAUTHORIZED", "PIN-koodin vaihtaminen ei ole sallittu.");
  }
  const newPin = requireString(body.newPin, "Uusi PIN", 6);
  if (!/^\d{6}$/.test(newPin)) {
    throw new ApiError(400, "INVALID_PIN_FORMAT", "PIN-koodin pitää olla kuusinumeroinen.");
  }
  const pinHash = (await hash(newPin, 12)).replace(/^\$2[aby]\$/, "$2a$");
  const { data: rotatedCount, error } = await admin.rpc("rotate_all_baby_pin_hashes", {
    new_pin_hash: pinHash,
  });
  if (error) throw error;
  return success({ rotatedCount }, origin);
}

async function handleProtectedOperation(
  operation: string,
  body: Record<string, unknown>,
  request: Request,
  babyId: string,
  origin: string | null,
) {
  switch (operation) {
    case "list-photos": {
      const { data, error } = await admin
        .from("daily_photos")
        .select("id, baby_id, photo_date, photo_path, is_favorite, memory_caption")
        .eq("baby_id", babyId)
        .order("photo_date", { ascending: false });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "photo-url": {
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const variant = body.variant === "thumb" ? "thumb" : "full";
      const options = variant === "thumb"
        ? { transform: { width: 560, resize: "contain" as const, quality: 72 } }
        : undefined;
      const { data, error } = await admin.storage
        .from("daily-photos")
        .createSignedUrl(photo.photo_path, SIGNED_URL_TTL_SECONDS, options);
      if (error) throw error;
      if (!data?.signedUrl) throw new ApiError(500, "URL_CREATION_FAILED", "Kuvan osoitetta ei voitu luoda.");
      return success({ url: data.signedUrl }, origin);
    }
    case "set-favorite": {
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const value = body.value === true;
      const { data, error } = await admin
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
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const value = body.memoryLabel === null
        ? null
        : requireString(body.memoryLabel, "Muisto", 120);
      const { data, error } = await admin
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
      const { data, error } = await admin
        .from("daily_journal_entries")
        .select("id, photo_id, entry_date, original_transcript, entry_text")
        .eq("baby_id", babyId)
        .order("entry_date", { ascending: false });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "summarize-day-entry": {
      return await summarizeDiaryTranscript(body.originalTranscript, origin);
    }
    case "save-day-entry": {
      const entryDate = requireDate(body.entryDate);
      const originalTranscript = requireString(body.originalTranscript, "Alkuperäinen teksti", 12000);
      const entryText = requireString(body.entryText, "Päivämerkintä", 5000);
      const photoId = body.photoId === null || body.photoId === undefined || body.photoId === ""
        ? null
        : requireUuid(body.photoId, "photoId");
      if (photoId) {
        const photo = await assertBabyPhoto(photoId, babyId);
        if (photo.photo_date !== entryDate) {
          throw new ApiError(400, "INVALID_PHOTO_DATE", "Kuva ja päivämerkintä kuuluvat eri päiville.");
        }
      }
      const { data: existing, error: findError } = await admin
        .from("daily_journal_entries")
        .select("id")
        .eq("baby_id", babyId)
        .eq("entry_date", entryDate)
        .maybeSingle();
      if (findError) throw findError;
      if (existing && body.replaceExisting !== true) {
        throw new ApiError(409, "ENTRY_EXISTS", "Päivälle on jo päivämerkintä. Vahvista korvaaminen.");
      }
      const { data, error } = await admin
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
      const { data, error } = await admin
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
      const photoIds = await ownedPhotoIds(body.photoIds, babyId);
      if (photoIds.length === 0) return success([], origin);
      const { data, error } = await admin
        .from("photo_reactions")
        .select("id, photo_id, emoji")
        .eq("baby_id", babyId)
        .in("photo_id", photoIds);
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "toggle-reaction": {
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const emoji = requireString(body.emoji, "Reaktio", 8);
      const allowed = ["❤️", "😍", "🥰", "😂"];
      if (!allowed.includes(emoji)) throw new ApiError(400, "INVALID_REACTION", "Reaktio ei ole kelvollinen.");
      const { data: existing, error: findError } = await admin
        .from("photo_reactions")
        .select("id")
        .eq("photo_id", photo.id)
        .eq("baby_id", babyId)
        .eq("emoji", emoji)
        .limit(1)
        .maybeSingle();
      if (findError) throw findError;
      if (existing) {
        const { error } = await admin.from("photo_reactions").delete().eq("id", existing.id).eq("baby_id", babyId);
        if (error) throw error;
      } else {
        const { error } = await admin
          .from("photo_reactions")
          .insert({ photo_id: photo.id, baby_id: babyId, emoji });
        if (error) throw error;
      }
      return await handleProtectedOperation(
        "list-reactions",
        { photoIds: [photo.id] },
        request,
        babyId,
        origin,
      );
    }
    case "comment-counts": {
      const photoIds = await ownedPhotoIds(body.photoIds, babyId);
      if (photoIds.length === 0) return success({}, origin);
      const { data, error } = await admin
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
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const { data, error } = await admin
        .from("photo_comments")
        .select("id, photo_id, body, created_at, author_name")
        .eq("photo_id", photo.id)
        .eq("baby_id", babyId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    case "add-comment": {
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const comment = requireString(body.body, "Kommentti", 5000);
      const authorName = requireString(body.authorName, "Nimi", 80);
      const { data, error } = await admin
        .from("photo_comments")
        .insert({ photo_id: photo.id, baby_id: babyId, body: comment, author_name: authorName })
        .select("id, photo_id, body, created_at, author_name")
        .single();
      if (error) throw error;
      return success(data, origin);
    }
    case "update-comment": {
      await assertBabyPhoto(body.photoId, babyId);
      const commentId = requireUuid(body.commentId, "commentId");
      const comment = requireString(body.body, "Kommentti", 5000);
      const { data, error } = await admin
        .from("photo_comments")
        .update({ body: comment })
        .eq("id", commentId)
        .eq("photo_id", body.photoId)
        .eq("baby_id", babyId)
        .select("id, photo_id, body, created_at, author_name")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new ApiError(404, "COMMENT_NOT_FOUND", "Kommenttia ei löytynyt.");
      return success(data, origin);
    }
    case "delete-comment": {
      await assertBabyPhoto(body.photoId, babyId);
      const commentId = requireUuid(body.commentId, "commentId");
      const { data, error } = await admin
        .from("photo_comments")
        .delete()
        .eq("id", commentId)
        .eq("photo_id", body.photoId)
        .eq("baby_id", babyId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new ApiError(404, "COMMENT_NOT_FOUND", "Kommenttia ei löytynyt.");
      return success({ id: data.id }, origin);
    }
    case "delete-photo": {
      const photo = await assertBabyPhoto(body.photoId, babyId);
      const pathName = photo.photo_path.split("/").pop() ?? photo.id;
      const quarantinePath = `.trash/${babyId}/${photo.id}-${pathName}`;
      const { error: moveError } = await admin.storage
        .from("daily-photos")
        .move(photo.photo_path, quarantinePath);
      if (moveError) throw moveError;

      const { data, error } = await admin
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
      const { error: storageError } = await admin.storage.from("daily-photos").remove([quarantinePath]);
      if (storageError) {
        console.error("Private photo cleanup failed", {
          photoId: photo.id,
          quarantinePath,
          storageError: storageError.message,
        });
        return success({ id: data.id, storageCleanupPending: true }, origin);
      }
      return success({ id: data.id, storageCleanupPending: false }, origin);
    }
    default:
      throw new ApiError(400, "UNKNOWN_OPERATION", "Tuntematon pyyntö.");
  }
}

async function handleUpload(formData: FormData, babyId: string, origin: string | null) {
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

  const { data: previous, error: previousError } = await admin
    .from("daily_photos")
    .select("photo_path")
    .eq("baby_id", babyId)
    .eq("photo_date", date)
    .maybeSingle();
  if (previousError) throw previousError;

  const { error: uploadError } = await admin.storage
    .from("daily-photos")
    .upload(path, file, { upsert: true, contentType: file.type });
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
    const { error: cleanupError } = await admin.storage.from("daily-photos").remove([path]);
    if (cleanupError) {
      console.error("Uploaded photo cleanup after database failure failed", {
        path,
        cleanupError: cleanupError.message,
      });
    }
    throw error;
  }

  if (previous?.photo_path && previous.photo_path !== path) {
    const { error: cleanupError } = await admin.storage.from("daily-photos").remove([previous.photo_path]);
    if (cleanupError) console.error("Old photo cleanup failed", cleanupError.message);
  }
  return success(data, origin);
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: { code: "METHOD_NOT_ALLOWED", message: "Method not allowed" } }, 405, origin);
  }

  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const session = await verifySession(request.headers.get("x-imiisa-session"));
      const formData = await request.formData();
      const operation = formData.get("operation");
      if (operation === "transcribe-diary-audio") {
        return await transcribeAudio(formData, origin);
      }
      if (operation === "upload-photo") {
        return await handleUpload(formData, session.babyId, origin);
      }
      throw new ApiError(400, "UNKNOWN_OPERATION", "Tuntematon pyyntö.");
    }

    const body = await request.json() as Record<string, unknown>;
    const operation = requireString(body.operation, "operation", 64);
    if (operation === "rotate-pin") return await rotatePin(request, body, origin);
    if (operation === "list-babies") {
      const { data, error } = await admin
        .from("babies")
        .select("id, name")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return success(data ?? [], origin);
    }
    if (operation === "login") return await handleLogin(request, body, origin);

    const session = await verifySession(request.headers.get("x-imiisa-session"));
    return await handleProtectedOperation(operation, body, request, session.babyId, origin);
  } catch (error) {
    if (error instanceof ApiError) {
      return jsonResponse({ error: { code: error.code, message: error.message } }, error.status, origin);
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
