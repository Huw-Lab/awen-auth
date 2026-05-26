import { SignJWT, jwtVerify, importJWK } from "jose";

export type TokenPayload = Record<string, unknown> & {
  email?: string;
  name?: string;
  role?: string;
  tool?: string;
  typ?: string;
  exp?: number;
  iat?: number;
};

function parsePrivateJwk(env: { SIGNING_PRIVATE_JWK: string; SIGNING_KID?: string }) {
  const jwk = JSON.parse(env.SIGNING_PRIVATE_JWK) as JsonWebKey & { kid?: string };
  const kid = env.SIGNING_KID || jwk.kid || "awen-auth-1";
  return { jwk, kid };
}

export function publicJwkFromPrivate(privateJwk: JsonWebKey & { kid?: string }, kid: string) {
  if (!privateJwk.x || typeof privateJwk.x !== "string") {
    throw new Error("SIGNING_PRIVATE_JWK missing OKP public coordinate 'x'");
  }
  return {
    kty: privateJwk.kty,
    crv: privateJwk.crv,
    x: privateJwk.x,
    kid,
    use: "sig",
    alg: "EdDSA",
  };
}

let cachedPublicJwk: JsonWebKey | null = null;
let cachedKid: string | null = null;

export async function getPublicJwk(env: {
  SIGNING_PRIVATE_JWK: string;
  SIGNING_KID?: string;
}): Promise<JsonWebKey> {
  if (cachedPublicJwk && cachedKid) {
    return { ...cachedPublicJwk, kid: cachedKid };
  }
  const { jwk, kid } = parsePrivateJwk(env);
  const publicJwk = publicJwkFromPrivate(jwk, kid);
  cachedPublicJwk = publicJwk;
  cachedKid = kid;
  return publicJwk;
}

export async function getJwks(env: {
  SIGNING_PRIVATE_JWK: string;
  SIGNING_KID?: string;
  JWKS_JSON?: string;
}) {
  if (env.JWKS_JSON) {
    return JSON.parse(env.JWKS_JSON) as { keys: JsonWebKey[] };
  }
  const publicJwk = await getPublicJwk(env);
  return { keys: [publicJwk] };
}

async function signingKey(env: { SIGNING_PRIVATE_JWK: string; SIGNING_KID?: string }) {
  const { jwk, kid } = parsePrivateJwk(env);
  const key = await importJWK({ ...jwk, alg: "EdDSA" }, "EdDSA");
  return { key, kid };
}

async function verifyKey(env: { SIGNING_PRIVATE_JWK: string; SIGNING_KID?: string }) {
  const publicJwk = await getPublicJwk(env);
  return importJWK(publicJwk, "EdDSA");
}

export async function signToken(
  payload: TokenPayload,
  env: { SIGNING_PRIVATE_JWK: string; SIGNING_KID?: string }
): Promise<string> {
  const { key, kid } = await signingKey(env);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid })
    .sign(key);
}

export async function verifyToken(
  token: string,
  env: { SIGNING_PRIVATE_JWK: string; SIGNING_KID?: string }
): Promise<TokenPayload | null> {
  try {
    const key = await verifyKey(env);
    const { payload } = await jwtVerify(token, key, { algorithms: ["EdDSA"] });
    return payload as TokenPayload;
  } catch {
    return null;
  }
}
