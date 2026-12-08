import { supabaseAnonKey, supabaseUrl } from "./supabase";

const FUNCTION_URL = import.meta.env.DEV
  ? "/functions/v1/imiisa-api"
  : `${supabaseUrl}/functions/v1/imiisa-api`;

export type ApiBaby = {
  id: string;
  name: string;
  birth_date?: string | null;
};

export type ApiPhoto = {
  id: string;
  photo_date: string;
  photo_path: string;
  is_favorite: boolean;
  memory_caption: string | null;
};

export type ApiReaction = {
  id: string;
  photo_id: string;
  emoji: string;
};

export type ApiComment = {
  id: string;
  photo_id: string;
  body: string;
  created_at: string;
  author_name: string | null;
};

export type ApiDayEntry = {
  id: string;
  photo_id: string | null;
  entry_date: string;
  original_transcript: string;
  entry_text: string;
};

export class ImiisaApiError extends Error {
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

type ApiEnvelope<T> =
  | { data: T }
  | { error: { code: string; message: string } };

async function parseResponse<T>(response: Response) {
  let envelope: ApiEnvelope<T>;
  try {
    envelope = await response.json() as ApiEnvelope<T>;
  } catch {
    throw new ImiisaApiError(response.status, "INVALID_RESPONSE", "Palvelin palautti virheellisen vastauksen.");
  }
  if ("error" in envelope) {
    throw new ImiisaApiError(response.status, envelope.error.code, envelope.error.message);
  }
  return envelope.data;
}

async function request<T>(operation: string, body: Record<string, unknown> = {}, sessionToken?: string) {
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      "Content-Type": "application/json",
      ...(sessionToken ? { "x-imiisa-session": sessionToken } : {}),
    },
    body: JSON.stringify({ operation, ...body }),
  });
  return parseResponse<T>(response);
}

export function listBabies() {
  return request<ApiBaby[]>("list-babies");
}

export function loginWithPin(babyId: string, pin: string) {
  return request<{ baby: ApiBaby; token: string; expiresAt: string }>("login", { babyId, pin });
}

export function protectedRequest<T>(
  sessionToken: string,
  operation: string,
  body: Record<string, unknown> = {},
) {
  return request<T>(operation, body, sessionToken);
}

export async function uploadPhoto(sessionToken: string, photoDate: string, file: File) {
  const formData = new FormData();
  formData.set("operation", "upload-photo");
  formData.set("photoDate", photoDate);
  formData.set("file", file);
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      "x-imiisa-session": sessionToken,
    },
    body: formData,
  });
  return parseResponse<ApiPhoto>(response);
}

export async function transcribeDiaryAudio(sessionToken: string, file: Blob) {
  const formData = new FormData();
  formData.set("operation", "transcribe-diary-audio");
  formData.set("file", file, file.type.includes("mp4") ? "recording.mp4" : "recording.webm");
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      "x-imiisa-session": sessionToken,
    },
    body: formData,
  });
  return parseResponse<{ transcript: string }>(response);
}
