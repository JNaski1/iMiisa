import { Webhook } from "npm:standardwebhooks@1.0.0";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const resendApiKey = Deno.env.get("RESEND_API_KEY");
const hookSecret = Deno.env.get("AUTH_EMAIL_HOOK_SECRET");
const sender = Deno.env.get("AUTH_EMAIL_FROM");
const siteUrl = Deno.env.get("IMIISA_SITE_URL");
const resendApiUrl =
  Deno.env.get("RESEND_API_URL") ?? "https://api.resend.com/emails";
const webhookSecret = hookSecret?.replace(/^v1,/, "") ?? "";

if (!supabaseUrl || !resendApiKey || !webhookSecret || !sender || !siteUrl) {
  throw new Error("Missing required auth email environment variables.");
}

const supportedActions = new Set(["signup", "invite", "recovery", "magiclink"]);

type HookPayload = {
  user?: {
    email?: string;
  };
  email_data?: {
    token_hash?: string;
    redirect_to?: string;
    email_action_type?: string;
  };
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function actionCopy(action: string) {
  if (action === "invite") {
    return {
      subject: "Sinut on kutsuttu iMiisaan",
      heading: "Tervetuloa iMiisaan",
      body: "Aseta salasana ja hyväksy perhekutsu alla olevasta linkistä.",
      button: "Avaa kutsu",
    };
  }
  if (action === "recovery") {
    return {
      subject: "Palauta iMiisa-salasanasi",
      heading: "Palauta salasana",
      body: "Avaa linkki asettaaksesi iMiisa-tilillesi uuden salasanan.",
      button: "Aseta uusi salasana",
    };
  }
  return {
    subject: "Vahvista iMiisa-käyttäjätilisi",
    heading: "Vahvista sähköpostiosoitteesi",
    body: "Viimeistele iMiisa-tilin luominen tai kirjautuminen alla olevasta linkistä.",
    button: "Vahvista sähköposti",
  };
}

async function idempotencyKey(tokenHash: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(tokenHash),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }
  const rawBody = await request.text();
  let payload: HookPayload;
  try {
    payload = new Webhook(webhookSecret).verify(
      rawBody,
      Object.fromEntries(request.headers.entries()),
    ) as HookPayload;
  } catch {
    return json({ error: "Unauthorized" }, 401);
  }

  const email = payload.user?.email?.trim();
  const action = payload.email_data?.email_action_type;
  const tokenHash = payload.email_data?.token_hash;
  const redirectTo = payload.email_data?.redirect_to || siteUrl!;
  if (
    !email ||
    !action ||
    !supportedActions.has(action) ||
    !tokenHash
  ) {
    return json({ error: "Unsupported auth email" }, 400);
  }

  let redirectUrl: URL;
  let siteOrigin: URL;
  try {
    redirectUrl = new URL(redirectTo);
    siteOrigin = new URL(siteUrl!);
  } catch {
    return json({ error: "Invalid redirect URL" }, 400);
  }
  if (redirectUrl.origin !== siteOrigin.origin) {
    return json({ error: "Redirect URL is not allowed" }, 400);
  }
  if (action === "invite") {
    redirectUrl.searchParams.set("auth_action", "invite");
  } else if (action === "recovery") {
    redirectUrl.searchParams.set("auth_action", "recovery");
  }

  const verifyUrl = new URL("/auth/v1/verify", supabaseUrl!);
  verifyUrl.searchParams.set("token", tokenHash);
  verifyUrl.searchParams.set("type", action);
  verifyUrl.searchParams.set("redirect_to", redirectUrl.toString());

  const copy = actionCopy(action);
  const safeLink = escapeHtml(verifyUrl.toString());
  const response = await fetch(resendApiUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": await idempotencyKey(tokenHash),
    },
    body: JSON.stringify({
      from: sender,
      to: [email],
      subject: copy.subject,
      html: [
        "<!doctype html>",
        '<html lang="fi"><body style="font-family:Arial,sans-serif;color:#201b36">',
        `<h1>${escapeHtml(copy.heading)}</h1>`,
        `<p>${escapeHtml(copy.body)}</p>`,
        `<p><a href="${safeLink}" style="display:inline-block;padding:12px 18px;border-radius:10px;background:#6654d9;color:#fff;text-decoration:none">${escapeHtml(copy.button)}</a></p>`,
        "<p>Jos et pyytänyt tätä viestiä, voit jättää sen huomiotta.</p>",
        "</body></html>",
      ].join(""),
    }),
  });

  if (!response.ok) {
    console.error("Resend auth email failed", response.status);
    return json({ error: "Email delivery failed" }, 502);
  }

  return json({});
});
