// awen-auth Cloudflare Worker
// Shared magic-link email auth substrate for all Awen tools.
//
// Endpoints:
//   POST /auth/request   {email, tool}       → emails magic link (15-min token)
//   GET  /auth/verify?token=...              → validates, mints session JWT (24h), redirects to app
//   GET  /auth/me                            → validates session JWT from Authorization header
//   GET  /.well-known/jwks.json              → public signing keys (EdDSA)
//   GET  /health                             → liveness check
//
// Stateless: no DB or KV. Tokens are EdDSA JWTs (kid in header). Allowlist lives in env.

import { getJwks, signToken, verifyToken } from "./jwt";

export interface Env {
  SIGNING_PRIVATE_JWK: string;  // Ed25519 private JWK JSON (only on issuer)
  SIGNING_KID?: string;         // optional override; default kid in JWK
  JWKS_JSON?: string;           // optional published JWKS (rotation: multiple keys)
  RESEND_API_KEY: string;
  RESEND_FROM: string;
  ALLOWLIST_JSON: string;
  APP_BASE_URLS_JSON: string;
  SESSION_TTL_SECONDS?: string;
  MAGIC_TTL_SECONDS?: string;
}

type AllowlistUser = {
  email: string;
  name?: string;
  role: string;
  tools: string[];
};
type Allowlist = { users: AllowlistUser[] };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return cors(req, new Response(null, { status: 204 }));
    }

    try {
      if (
        url.pathname === "/.well-known/jwks.json" &&
        (req.method === "GET" || req.method === "HEAD")
      ) {
        return jwksResponse(req, env);
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
        return cors(req, json({ ok: true, service: "awen-auth", version: "v2-eddsa" }));
      }
      if (req.method === "POST" && url.pathname === "/auth/request") {
        return cors(req, await handleAuthRequest(req, env));
      }
      if (req.method === "GET" && url.pathname === "/auth/verify") {
        return await handleAuthVerify(req, env, url);
      }
      if (req.method === "GET" && url.pathname === "/auth/me") {
        return cors(req, await handleAuthMe(req, env));
      }
      return cors(req, json({ ok: false, error: "not_found" }, 404));
    } catch (e: any) {
      return cors(req, json({ ok: false, error: "internal", detail: String(e?.message || e) }, 500));
    }
  },
};

async function jwksResponse(req: Request, env: Env): Promise<Response> {
  const jwks = await getJwks(env);
  if (req.method === "HEAD") {
    const res = new Response(null, { status: 200 });
    res.headers.set("Content-Type", "application/json; charset=utf-8");
    res.headers.set("Cache-Control", "public, max-age=300");
    return cors(req, res);
  }
  const res = json(jwks);
  res.headers.set("Cache-Control", "public, max-age=300");
  return cors(req, res);
}

async function handleAuthRequest(req: Request, env: Env): Promise<Response> {
  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "invalid_body" }, 400); }

  const email = String(body?.email || "").toLowerCase().trim();
  const tool = String(body?.tool || "").trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, error: "invalid_email" }, 400);
  if (!tool) return json({ ok: false, error: "tool_required" }, 400);

  const allowlist: Allowlist = JSON.parse(env.ALLOWLIST_JSON);
  const user = allowlist.users.find(u => u.email.toLowerCase() === email);
  if (!user) return json({ ok: false, error: "not_allowed" }, 403);
  if (!user.tools.includes(tool)) return json({ ok: false, error: "tool_not_permitted" }, 403);

  const appBaseUrls = JSON.parse(env.APP_BASE_URLS_JSON);
  const appBaseUrl = appBaseUrls[tool];
  if (!appBaseUrl) return json({ ok: false, error: "tool_misconfigured" }, 500);

  const now = nowSec();
  const magicTtl = parseInt(env.MAGIC_TTL_SECONDS || "900", 10);
  const linkToken = await signToken({
    email,
    name: user.name || email.split("@")[0],
    role: user.role,
    tool,
    nonce: cryptoRandomId(),
    iat: now,
    exp: now + magicTtl,
    typ: "magic_link",
  }, env);

  const verifyUrl = `${new URL(req.url).origin}/auth/verify?token=${encodeURIComponent(linkToken)}`;

  const isDevMode = !env.RESEND_API_KEY || env.RESEND_API_KEY.startsWith("dev:");
  if (isDevMode) {
    console.log(`[awen-auth dev-mode] magic link for ${email} (tool=${tool}): ${verifyUrl}`);
    return json({
      ok: true,
      message: "Dev mode: magic link returned in response (no email sent).",
      dev_magic_link: verifyUrl,
    });
  }

  const emailRes = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: [email],
      subject: `Sign in to ${tool} · Mewngofnodi`,
      html: emailTemplateHtml(verifyUrl, user.name || email, tool),
      text: emailTemplateText(verifyUrl, user.name || email, tool),
    }),
  });

  if (!emailRes.ok) {
    const detail = await emailRes.text();
    return json({ ok: false, error: "email_send_failed", detail }, 502);
  }

  return json({ ok: true, message: "Check your email — sign-in link sent." });
}

async function handleAuthVerify(req: Request, env: Env, url: URL): Promise<Response> {
  const token = url.searchParams.get("token");
  if (!token) return htmlError("Missing token in sign-in link.");

  const payload = await verifyToken(token, env);
  if (!payload || payload.typ !== "magic_link") {
    return htmlError("Sign-in link invalid or expired. Please request a new one from the app.");
  }

  const appBaseUrls = JSON.parse(env.APP_BASE_URLS_JSON);
  const appBaseUrl = appBaseUrls[String(payload.tool)];
  if (!appBaseUrl) return htmlError("App misconfigured. Contact the operator.");

  const now = nowSec();
  const sessionTtl = parseInt(env.SESSION_TTL_SECONDS || "86400", 10);
  const sessionToken = await signToken({
    email: payload.email,
    name: payload.name,
    role: payload.role,
    tool: payload.tool,
    sid: cryptoRandomId(),
    iat: now,
    exp: now + sessionTtl,
    typ: "session",
  }, env);

  const target = `${appBaseUrl}#session=${encodeURIComponent(sessionToken)}`;
  return new Response(null, { status: 302, headers: { Location: target } });
}

async function handleAuthMe(req: Request, env: Env): Promise<Response> {
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return json({ ok: false, error: "no_token" }, 401);

  const payload = await verifyToken(auth.substring(7), env);
  if (!payload || payload.typ !== "session") return json({ ok: false, error: "invalid_or_expired" }, 401);

  return json({
    ok: true,
    user: {
      email: payload.email,
      name: payload.name,
      role: payload.role,
      tool: payload.tool,
      sid: payload.sid,
      iat: payload.iat,
      exp: payload.exp,
    },
  });
}

function nowSec(): number { return Math.floor(Date.now() / 1000); }

function cryptoRandomId(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return Array.from(arr).map(b => b.toString(16).padStart(2, "0")).join("");
}

function json(obj: any, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function cors(req: Request, res: Response): Response {
  const origin = req.headers.get("Origin") || "*";
  res.headers.set("Access-Control-Allow-Origin", origin);
  res.headers.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.headers.set("Vary", "Origin");
  return res;
}

function htmlError(msg: string): Response {
  return new Response(`<!DOCTYPE html><html lang="en-GB"><head><meta charset="UTF-8"><title>Sign-in error</title>
<style>body{font-family:-apple-system,Roboto,Arial,sans-serif;background:#F4F5F7;color:#2C3640;padding:60px 24px;text-align:center;}
h1{color:#1F6E45;font-size:28px;margin-bottom:12px;}p{color:#5A6470;font-size:17px;line-height:1.5;max-width:480px;margin:0 auto 16px;}</style>
</head><body><h1>Hmm.</h1><p>${escapeHtml(msg)}</p></body></html>`, {
    status: 400,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function emailTemplateHtml(link: string, name: string, tool: string): string {
  const e = escapeHtml;
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#F4F5F7;font-family:-apple-system,Roboto,Arial,sans-serif;color:#2C3640;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F5F7;padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;background:#FFFFFF;border-radius:12px;padding:32px;box-shadow:0 2px 12px rgba(44,54,64,.08);text-align:left;">
        <tr><td>
          <div style="color:#1F6E45;font-weight:700;font-size:20px;letter-spacing:.02em;margin-bottom:4px;">Awen</div>
          <h1 style="color:#2C3640;font-size:24px;margin:8px 0 6px;font-weight:700;">Croeso, ${e(name)}.</h1>
          <p style="color:#5A6470;margin:0 0 24px;font-size:16px;line-height:1.5;">Click the link below to sign in to <strong style="color:#2C3640;">${e(tool)}</strong>. It's good for 15 minutes.</p>
          <p style="text-align:center;margin:24px 0;">
            <a href="${e(link)}" style="display:inline-block;background:#1F6E45;color:#FFFFFF;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:500;font-size:16px;">Sign in to ${e(tool)}</a>
          </p>
          <p style="color:#8A929B;font-size:13px;margin:24px 0 6px;">Or paste this URL into your browser:</p>
          <p style="color:#5A6470;font-size:12px;word-break:break-all;font-family:'SF Mono',Menlo,Consolas,monospace;background:#F4F5F7;padding:10px 12px;border-radius:6px;margin:0 0 24px;">${e(link)}</p>
          <hr style="border:none;border-top:1px solid #E8EBED;margin:20px 0;" />
          <p style="color:#8A929B;font-size:13px;margin:0;">If you didn't request this, you can ignore the email. The link expires automatically.</p>
        </td></tr>
      </table>
      <p style="color:#8A929B;font-size:12px;margin-top:20px;">Awen · auditable provenance for place-rooted knowledge</p>
    </td></tr>
  </table>
</body></html>`;
}

function emailTemplateText(link: string, name: string, tool: string): string {
  return `Croeso, ${name}.

Click the link below to sign in to ${tool}. It's good for 15 minutes.

${link}

If you didn't request this, you can ignore this email.

— Awen`;
}
