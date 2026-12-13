import { supabase, supabaseAnonKey, supabaseUrl } from "./supabase";

const FUNCTION_URL = import.meta.env.DEV
  ? "/functions/v1/imiisa-api"
  : `${supabaseUrl}/functions/v1/imiisa-api`;

export type FamilyRole = "owner" | "parent" | "viewer";

export type ApiBaby = {
  id: string;
  name: string;
  birth_date?: string | null;
};

export type ApiFamily = {
  id: string;
  name: string;
  role: FamilyRole;
  babies: ApiBaby[];
};

export type ApiContext = {
  user: {
    id: string;
    email: string;
    displayName: string;
  };
  families: ApiFamily[];
};

export type ApiFamilyMember = {
  id: string;
  user_id: string | null;
  invited_email: string;
  invited_name: string | null;
  role: FamilyRole;
  status: "pending" | "active";
  invited_at: string;
  accepted_at: string | null;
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
  created_by: string | null;
  reactor_name: string;
};

export type ApiComment = {
  id: string;
  photo_id: string;
  body: string;
  created_at: string;
  author_name: string | null;
  created_by: string | null;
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

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function errorDetails(value: unknown) {
  if (!isRecord(value)) return null;
  const code = typeof value.code === "string" ? value.code : null;
  const message = typeof value.message === "string" ? value.message : null;
  return code || message ? { code, message } : null;
}

async function parseResponse<T>(response: Response) {
  let envelope: unknown;
  try {
    envelope = await response.json();
  } catch {
    throw new ImiisaApiError(
      response.status,
      "INVALID_RESPONSE",
      "Palvelin palautti virheellisen vastauksen.",
    );
  }

  const functionError = isRecord(envelope) ? errorDetails(envelope.error) : null;
  if (functionError) {
    throw new ImiisaApiError(
      response.status,
      functionError.code ?? "API_ERROR",
      functionError.message ?? "Pyyntö epäonnistui.",
    );
  }

  if (!response.ok) {
    const gatewayError = errorDetails(envelope);
    throw new ImiisaApiError(
      response.status,
      gatewayError?.code ?? "HTTP_ERROR",
      gatewayError?.message ?? "Pyyntö epäonnistui.",
    );
  }

  if (!isRecord(envelope) || !("data" in envelope)) {
    throw new ImiisaApiError(
      response.status,
      "INVALID_RESPONSE",
      "Palvelin palautti virheellisen vastauksen.",
    );
  }

  return envelope.data as T;
}

async function accessToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  const token = data.session?.access_token;
  if (!token) {
    throw new ImiisaApiError(401, "AUTH_REQUIRED", "Kirjaudu uudelleen sisään.");
  }
  return token;
}

async function request<T>(
  operation: string,
  body: Record<string, unknown> = {},
) {
  const token = await accessToken();
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ operation, ...body }),
  });
  return parseResponse<T>(response);
}

export function getAppContext() {
  return request<ApiContext>("get-context");
}

export function accountRequest<T>(
  operation: string,
  body: Record<string, unknown> = {},
) {
  return request<T>(operation, body);
}

export function protectedRequest<T>(
  babyId: string,
  operation: string,
  body: Record<string, unknown> = {},
) {
  return request<T>(operation, { ...body, babyId });
}

export async function uploadPhoto(
  babyId: string,
  photoDate: string,
  file: File,
) {
  const formData = new FormData();
  formData.set("operation", "upload-photo");
  formData.set("babyId", babyId);
  formData.set("photoDate", photoDate);
  formData.set("file", file);
  const token = await accessToken();
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  return parseResponse<ApiPhoto>(response);
}

export async function transcribeDiaryAudio(
  babyId: string,
  file: Blob,
) {
  const formData = new FormData();
  formData.set("operation", "transcribe-diary-audio");
  formData.set("babyId", babyId);
  formData.set("file", file, file.type.includes("mp4") ? "recording.mp4" : "recording.webm");
  const token = await accessToken();
  const response = await fetch(FUNCTION_URL, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
  return parseResponse<{ transcript: string }>(response);
}
