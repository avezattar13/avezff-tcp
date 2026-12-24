// Vercel Serverless Function (Node.js runtime)
// Handles login via /verify-password and sends the 5-group invite with the fresh session.

const BASE_URL = "https://app.ffbot.site";
const VERIFY_PATH = "/verify-password";
const INVITE_PATH = "/api/send-5group-invite";

// Optional env override; defaults to the password you provided
const BOT_PASSWORD = process.env.FFBOT_PASSWORD || "shadowffbot";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

// Cache the session in module memory between warm invocations (expires in 60m; refresh at 50m)
let cachedSession = null; // { cookie: string, expiresAt: number }

async function getSessionCookie(forceRefresh = false) {
  const now = Date.now();

  if (!forceRefresh && cachedSession && now < cachedSession.expiresAt) {
    return cachedSession.cookie;
  }

  const res = await fetch(`${BASE_URL}${VERIFY_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "*/*",
      "Origin": BASE_URL,
      "Referer": `${BASE_URL}/access`,
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ password: BOT_PASSWORD }),
  });

  // Get Set-Cookie header (Node fetch supports getSetCookie())
  let setCookies = [];
  if (typeof res.headers.getSetCookie === "function") {
    setCookies = res.headers.getSetCookie();
  } else {
    const single = res.headers.get("set-cookie");
    if (single) setCookies = [single];
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Login failed (${res.status}): ${errText || res.statusText}`);
  }

  // Find shadow_gamerz_session cookie
  const sessionRaw = setCookies.find((c) =>
    c.toLowerCase().startsWith("shadow_gamerz_session=")
  );

  if (!sessionRaw) {
    throw new Error("Login succeeded but no shadow_gamerz_session cookie was returned.");
  }

  // Extract "name=value" (strip attributes like Path, HttpOnly, Expires)
  const cookiePair = sessionRaw.split(";")[0].trim();

  // Cache for 50 minutes (token lasts 60 minutes)
  cachedSession = {
    cookie: cookiePair,
    expiresAt: now + 50 * 60 * 1000,
  };

  return cookiePair;
}

async function sendInvite(uid, forceRefresh = false) {
  const cookie = await getSessionCookie(forceRefresh);

  const upstream = await fetch(`${BASE_URL}${INVITE_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "*/*",
      "Origin": BASE_URL,
      "Referer": `${BASE_URL}/5group`,
      "User-Agent": USER_AGENT,
      "Cookie": cookie,
    },
    body: JSON.stringify({ uid: String(uid) }),
  });

  const text = await upstream.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }

  return { status: upstream.status, ok: upstream.ok, data };
}

export default async function handler(req, res) {
  // CORS headers (useful if calling from custom domain or local test)
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ success: false, error: "Method not allowed. Use POST." });
  }

  try {
    // Parse body (handle both object and string)
    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { body = {}; }
    }
    body = body || {};

    const uid = String(body.uid || "").trim();

    if (!/^\d{6,15}$/.test(uid)) {
      return res.status(400).json({
        success: false,
        error: "Invalid UID. Must be 6 to 15 digits.",
      });
    }

    // First attempt
    let result = await sendInvite(uid, false);

    // If session expired/invalid (401), refresh session once and retry
    if (result.status === 401) {
      cachedSession = null;
      result = await sendInvite(uid, true);
    }

    // Return upstream result
    if (typeof result.data === "object" && result.data !== null) {
      return res.status(result.status).json(result.data);
    }

    return res.status(result.status).json({
      success: result.ok,
      message: typeof result.data === "string" ? result.data : JSON.stringify(result.data),
    });
  } catch (err) {
    console.error("Server error:", err);
    return res.status(500).json({
      success: false,
      error: err.message || "Internal server error",
    });
  }
}
