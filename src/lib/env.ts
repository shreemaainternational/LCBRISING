import { z } from 'zod';

// --- Supabase project-ref reconciliation ---------------------------------
// A common production failure mode is stale Vercel env vars: the URL
// points at one Supabase project but the anon key (or service-role key)
// is from a different — sometimes paused — project. Every request then
// fails with "Invalid API key", and the only fix used to be a manual
// dashboard edit.
//
// Instead, we reconcile here at module-load: extract the project ref
// from each value and, if they disagree, drop the odd ones out. The
// baked Zod .default(...) values below act as a known-good fallback
// pair (URL + anon) for the active LCBRising project.

const BAKED_SUPABASE_URL = 'https://mvtqqlfzawyhntnsavbx.supabase.co';
const BAKED_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im12dHFxbGZ6YXd5aG50bnNhdmJ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0ODk3OTksImV4cCI6MjA5MTA2NTc5OX0.x4m5jPXReQLikS2N2vox-ck406RzpqWOc-0qLOstqS4';
const BAKED_SUPABASE_REF = 'mvtqqlfzawyhntnsavbx';

function refFromUrl(url: string | undefined | null): string | null {
  if (!url) return null;
  const m = normalizeSupabaseUrl(url).match(/^https?:\/\/([a-z0-9]+)\.supabase\.co$/i);
  return m?.[1] ?? null;
}

function isCustomSupabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(normalizeSupabaseUrl(url));
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname !== 'supabase.co' && !parsed.hostname.endsWith('.supabase.co');
  } catch {
    return false;
  }
}

function refFromJwt(jwt: string | undefined | null): string | null {
  if (!jwt) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const payloadB64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payloadB64 + '='.repeat((4 - (payloadB64.length % 4)) % 4);
    const json = Buffer.from(padded, 'base64').toString('utf8');
    const claims = JSON.parse(json) as { ref?: unknown };
    return typeof claims.ref === 'string' ? claims.ref : null;
  } catch {
    return null;
  }
}

function reconcileSupabase(): { url: string; anonKey: string; serviceRoleKey: string | undefined; fellBackToBaked: boolean } {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const rawAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const rawSr = process.env.SUPABASE_SERVICE_ROLE_KEY;

  const urlRef = refFromUrl(rawUrl);
  const anonRef = refFromJwt(rawAnon);
  const srRef = refFromJwt(rawSr);

  // Best matching pair: prefer URL+anon when they agree.
  const customDomain = isCustomSupabaseUrl(rawUrl);
  let url = rawUrl ? normalizeSupabaseUrl(rawUrl) : BAKED_SUPABASE_URL;
  let anonKey = rawAnon ?? BAKED_SUPABASE_ANON_KEY;
  let chosenRef = customDomain ? anonRef : urlRef && anonRef && urlRef === anonRef ? urlRef : null;
  const fellBackToBaked = !rawUrl || !rawAnon || (!customDomain && !chosenRef);

  if (fellBackToBaked) {
    // Pair disagrees (or one side missing) — fall back to the baked
    // known-good pair rather than ship a guaranteed-broken combo.
    url = BAKED_SUPABASE_URL;
    anonKey = BAKED_SUPABASE_ANON_KEY;
    chosenRef = BAKED_SUPABASE_REF;
    if (rawUrl && rawAnon && process.env.NODE_ENV !== 'production') {
      console.warn(
        `[env] Supabase URL/anon-key mismatch (url ref=${urlRef ?? 'unknown'}, anon ref=${anonRef ?? 'unknown'}). ` +
          `Falling back to baked defaults for project ref "${BAKED_SUPABASE_REF}".`,
      );
    }
  }

  // Custom domains do not expose a project ref, so only reject a provable key mismatch.
  const serviceRoleKey = rawSr && (customDomain && !fellBackToBaked
    ? !chosenRef || !srRef || srRef === chosenRef
    : srRef === chosenRef) ? rawSr : undefined;
  if (rawSr && !serviceRoleKey && process.env.NODE_ENV !== 'production') {
    console.warn(
      `[env] SUPABASE_SERVICE_ROLE_KEY belongs to project ref "${srRef ?? 'unknown'}", ` +
        `not active project "${chosenRef}". Dropping it — admin-only routes will degrade gracefully.`,
    );
  }

  return { url, anonKey, serviceRoleKey, fellBackToBaked };
}

const reconciled = reconcileSupabase();

/**
 * Normalize a Supabase project URL down to its bare origin.
 *
 * Supabase API URLs are ALWAYS just `https://<ref>.supabase.co` (or a
 * custom-domain root) with no path. supabase-js builds every request by
 * appending a service prefix (`/auth/v1/token`, `/rest/v1/<table>`, …) to
 * this value. If the configured URL carries a stray trailing slash, an
 * accidental path (`/rest/v1`), surrounding whitespace, or the direct-DB
 * host (`db.<ref>.supabase.co`, which is Postgres — NOT the API gateway),
 * the composed request path is wrong and Supabase's gateway rejects it
 * with "Invalid path specified in request URL" (auth) or a schema/route
 * error (rest). Collapsing to the origin here makes those env typos
 * harmless instead of a hard, cryptic login failure.
 */
export function normalizeSupabaseUrl(raw: string): string {
  const trimmed = (raw ?? '').trim();
  try {
    const u = new URL(trimmed);
    // The direct-database host is not the API gateway. Map it back to the
    // gateway host so auth/rest calls resolve. Guarded to the exact
    // `db.<ref>.supabase.co` shape so custom domains are untouched.
    const host = /^db\.[a-z0-9]+\.supabase\.co$/i.test(u.host)
      ? u.host.replace(/^db\./i, '')
      : u.host;
    return `${u.protocol}//${host}`;
  } catch {
    // Not a parseable URL — fall back to trimming a trailing slash so the
    // downstream zod .url() check still runs against the caller's value.
    return trimmed.replace(/\/+$/, '');
  }
}

// The account donations and invoices are paid into. Not a secret. UPI_VPA in
// the host's variables overrides it.
const CLUB_UPI_VPA = 'shreemaainternational-1@okicici';
// The earlier default, which the club reported as wrong. Never used, even if
// it was copied into the host's variables from .env.example.
const RETIRED_UPI_VPA = '9712299333@ybl';
const upiVpa = z.string().optional().transform((v) => {
  const id = v?.trim();
  return id && id.toLowerCase() !== RETIRED_UPI_VPA ? id : CLUB_UPI_VPA;
});

const schema = z.object({
  NEXT_PUBLIC_SITE_URL: z
    .string()
    .url()
    .default(
      // Never fall back to localhost in production — that would poison every
      // canonical/OG URL, the sitemap, and robots.txt with localhost links.
      process.env.NODE_ENV === 'production'
        ? 'https://barodarisingstar.com'
        : 'http://localhost:3000',
    ),
  NEXT_PUBLIC_SITE_NAME: z.string().default('Lions Club of Baroda Rising Star'),

  // Supabase is optional at module-load time so the app still builds
  // and serves marketing pages before the project is wired up.
  // Routes that actually call Supabase will throw a clear error if missing.
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url()
    .default('https://mvtqqlfzawyhntnsavbx.supabase.co')
    .transform(normalizeSupabaseUrl),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20).default("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im12dHFxbGZ6YXd5aG50bnNhdmJ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0ODk3OTksImV4cCI6MjA5MTA2NTc5OX0.x4m5jPXReQLikS2N2vox-ck406RzpqWOc-0qLOstqS4"),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),

  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  NEXT_PUBLIC_RAZORPAY_KEY_ID: z.string().optional(),

  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),

  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_WHATSAPP_FROM: z.string().optional(),
  TWILIO_SMS_FROM: z.string().optional(),

  CRON_SECRET: z.string().optional(),
  ADMIN_BOOTSTRAP_EMAIL: z.string().email().optional(),
  // TEMPORARY diagnostic bypass — set to "1" to skip auth on /admin/*
  // and return a synthetic admin member. Remove in production.
  ADMIN_AUTH_BYPASS: z.string().optional(),

  // Vercel-injected deployment environment: 'production' | 'preview' | 'development'.
  // Lets us treat preview/branch deploys as non-production even though
  // Vercel builds them with NODE_ENV=production.
  VERCEL_ENV: z.string().optional(),
  // Explicit opt-in to allow the Lions sandbox sign-in on the LIVE
  // production domain (set to "true"). Off by default — the sandbox mints
  // a privileged synthetic session, so this must be a conscious choice.
  LIONS_SANDBOX_ALLOW_PRODUCTION: z.string().optional(),

  // --- AI ---
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_FALLBACK_MODEL: z.string().optional(),

  // --- Canva ---
  CANVA_CLIENT_ID: z.string().optional(),
  CANVA_CLIENT_SECRET: z.string().optional(),
  CANVA_API_KEY: z.string().optional(),
  CANVA_REDIRECT_URI: z.string().url().optional(),

  // --- Meta (FB + IG) ---
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  META_ACCESS_TOKEN: z.string().optional(),
  FACEBOOK_PAGE_ID: z.string().optional(),
  INSTAGRAM_BUSINESS_ID: z.string().optional(),

  // --- LinkedIn ---
  LINKEDIN_CLIENT_ID: z.string().optional(),
  LINKEDIN_CLIENT_SECRET: z.string().optional(),
  LINKEDIN_ACCESS_TOKEN: z.string().optional(),
  LINKEDIN_ORGANIZATION_URN: z.string().optional(),

  // --- Ayrshare (single-key gateway to FB / IG / LinkedIn / X / TikTok …) ---
  // When set, social posts route through Ayrshare instead of per-platform
  // Meta / LinkedIn credentials. Connect each network once in the Ayrshare
  // dashboard. PROFILE_KEY is only needed for Business-plan multi-profile.
  AYRSHARE_API_KEY: z.string().optional(),
  AYRSHARE_PROFILE_KEY: z.string().optional(),

  // --- WhatsApp Business (Cloud API alt to Twilio) ---
  WHATSAPP_BUSINESS_PHONE_ID: z.string().optional(),
  WHATSAPP_BUSINESS_TOKEN: z.string().optional(),

  // --- Cloudinary ---
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  CLOUDINARY_UPLOAD_PRESET: z.string().default('lcbrs_default'),

  // --- Branding (public) ---
  NEXT_PUBLIC_BRAND_PRIMARY: z.string().default('#1e3a8a'),
  NEXT_PUBLIC_BRAND_ACCENT: z.string().default('#fbbf24'),
  NEXT_PUBLIC_BRAND_LOGO_URL: z.string().optional(),

  // --- UPI / PhonePe payment collection ---
  UPI_VPA: upiVpa,
  UPI_PAYEE_NAME: z.string().default('Lions Club of Baroda Rising Star'),
  UPI_MERCHANT_CODE: z.string().optional(),
  PHONEPE_MERCHANT_ID: z.string().optional(),
  PHONEPE_SALT_KEY: z.string().optional(),
  PHONEPE_SALT_INDEX: z.string().optional(),
  PHONEPE_WEBHOOK_USERNAME: z.string().optional(),
  PHONEPE_WEBHOOK_PASSWORD: z.string().optional(),
  NEXT_PUBLIC_UPI_VPA: upiVpa,
  NEXT_PUBLIC_UPI_PAYEE_NAME: z.string().default('Lions Club of Baroda Rising Star'),
  NEXT_PUBLIC_STATIC_QR_URL: z.string().url().optional(),

  // Customer portal session signing. If unset, falls back to the
  // service role key (already secret) so the portal still works.
  PORTAL_SESSION_SECRET: z.string().optional(),

  // --- Lions OIDC / SSO (provider-agnostic) ---
  LIONS_OIDC_ISSUER: z.string().url().optional(),
  LIONS_OIDC_DISCOVERY_URL: z.string().url().optional(),
  LIONS_OIDC_CLIENT_ID: z.string().optional(),
  LIONS_OIDC_CLIENT_SECRET: z.string().optional(),
  LIONS_OIDC_REDIRECT_URI: z.string().url().optional(),
  LIONS_OIDC_SCOPES: z.string().optional(),
  LIONS_OIDC_AUDIENCE: z.string().optional(),
  LIONS_OIDC_PROVIDER_LABEL: z.string().optional(),

  // --- Lions International REST API (optional) ---
  LIONS_API_BASE_URL: z.string().url().optional(),
  LIONS_API_KEY: z.string().optional(),
  LIONS_API_ACCESS_TOKEN: z.string().optional(),
  LIONS_API_DISTRICT_CODE: z.string().optional(),
  LIONS_API_MULTI_DISTRICT_CODE: z.string().optional(),
  LIONS_WEBHOOK_SECRET: z.string().optional(),

  // --- Lions Portal (District Governor login) sync (optional) ---
  LIONS_PORTAL_LOGIN_URL: z.string().url().optional(),
  LIONS_PORTAL_DATA_URL: z.string().url().optional(),
  LIONS_PORTAL_USERNAME: z.string().optional(),
  LIONS_PORTAL_PASSWORD: z.string().optional(),
  LIONS_PORTAL_DISTRICT_CODE: z.string().optional(),

  // --- Lions newsroom blog crawler (public content, no auth) ---
  LIONS_BLOG_BASE_URL: z.string().url().default('https://www.lionsclubs.org'),
  LIONS_BLOG_PATH: z.string().default('/en/blog'),
  LIONS_BLOG_USER_AGENT: z.string().optional(),
  LIONS_BLOG_CONCURRENCY: z.coerce.number().int().min(1).max(16).optional(),
  LIONS_BLOG_MAX_POSTS: z.coerce.number().int().min(0).optional(),
  LIONS_BLOG_AUTOPUBLISH: z.string().optional(), // '1' → publish on import

  // --- Secret encryption at rest (AES-256-GCM wrapper) ---
  SECRET_ENCRYPTION_KEY: z.string().optional(),

  // --- Web Push (VAPID) ---
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),
});

const parsed = schema.parse({
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_SITE_NAME: process.env.NEXT_PUBLIC_SITE_NAME,
  NEXT_PUBLIC_SUPABASE_URL: reconciled.url,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: reconciled.anonKey,
  SUPABASE_SERVICE_ROLE_KEY: reconciled.serviceRoleKey,
  RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
  RAZORPAY_SECRET: process.env.RAZORPAY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  NEXT_PUBLIC_RAZORPAY_KEY_ID: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL,
  TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID,
  TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN,
  TWILIO_WHATSAPP_FROM: process.env.TWILIO_WHATSAPP_FROM,
  TWILIO_SMS_FROM: process.env.TWILIO_SMS_FROM,
  CRON_SECRET: process.env.CRON_SECRET,
  ADMIN_BOOTSTRAP_EMAIL: process.env.ADMIN_BOOTSTRAP_EMAIL,
  ADMIN_AUTH_BYPASS: process.env.ADMIN_AUTH_BYPASS,
  VERCEL_ENV: process.env.VERCEL_ENV,
  LIONS_SANDBOX_ALLOW_PRODUCTION: process.env.LIONS_SANDBOX_ALLOW_PRODUCTION,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_MODEL: process.env.OPENAI_MODEL,
  OPENAI_FALLBACK_MODEL: process.env.OPENAI_FALLBACK_MODEL,
  CANVA_CLIENT_ID: process.env.CANVA_CLIENT_ID,
  CANVA_CLIENT_SECRET: process.env.CANVA_CLIENT_SECRET,
  CANVA_API_KEY: process.env.CANVA_API_KEY,
  CANVA_REDIRECT_URI: process.env.CANVA_REDIRECT_URI,
  META_APP_ID: process.env.META_APP_ID,
  META_APP_SECRET: process.env.META_APP_SECRET,
  META_ACCESS_TOKEN: process.env.META_ACCESS_TOKEN,
  FACEBOOK_PAGE_ID: process.env.FACEBOOK_PAGE_ID,
  INSTAGRAM_BUSINESS_ID: process.env.INSTAGRAM_BUSINESS_ID,
  LINKEDIN_CLIENT_ID: process.env.LINKEDIN_CLIENT_ID,
  LINKEDIN_CLIENT_SECRET: process.env.LINKEDIN_CLIENT_SECRET,
  LINKEDIN_ACCESS_TOKEN: process.env.LINKEDIN_ACCESS_TOKEN,
  LINKEDIN_ORGANIZATION_URN: process.env.LINKEDIN_ORGANIZATION_URN,
  AYRSHARE_API_KEY: process.env.AYRSHARE_API_KEY,
  AYRSHARE_PROFILE_KEY: process.env.AYRSHARE_PROFILE_KEY,
  WHATSAPP_BUSINESS_PHONE_ID: process.env.WHATSAPP_BUSINESS_PHONE_ID,
  WHATSAPP_BUSINESS_TOKEN: process.env.WHATSAPP_BUSINESS_TOKEN,
  CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
  CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
  CLOUDINARY_UPLOAD_PRESET: process.env.CLOUDINARY_UPLOAD_PRESET,
  NEXT_PUBLIC_BRAND_PRIMARY: process.env.NEXT_PUBLIC_BRAND_PRIMARY,
  NEXT_PUBLIC_BRAND_ACCENT: process.env.NEXT_PUBLIC_BRAND_ACCENT,
  NEXT_PUBLIC_BRAND_LOGO_URL: process.env.NEXT_PUBLIC_BRAND_LOGO_URL,
  UPI_VPA: process.env.UPI_VPA,
  UPI_PAYEE_NAME: process.env.UPI_PAYEE_NAME,
  UPI_MERCHANT_CODE: process.env.UPI_MERCHANT_CODE,
  PHONEPE_MERCHANT_ID: process.env.PHONEPE_MERCHANT_ID,
  PHONEPE_SALT_KEY: process.env.PHONEPE_SALT_KEY,
  PHONEPE_SALT_INDEX: process.env.PHONEPE_SALT_INDEX,
  PHONEPE_WEBHOOK_USERNAME: process.env.PHONEPE_WEBHOOK_USERNAME,
  PHONEPE_WEBHOOK_PASSWORD: process.env.PHONEPE_WEBHOOK_PASSWORD,
  NEXT_PUBLIC_UPI_VPA: process.env.NEXT_PUBLIC_UPI_VPA,
  NEXT_PUBLIC_UPI_PAYEE_NAME: process.env.NEXT_PUBLIC_UPI_PAYEE_NAME,
  NEXT_PUBLIC_STATIC_QR_URL: process.env.NEXT_PUBLIC_STATIC_QR_URL,
  PORTAL_SESSION_SECRET: process.env.PORTAL_SESSION_SECRET,
  LIONS_OIDC_ISSUER: process.env.LIONS_OIDC_ISSUER,
  LIONS_OIDC_DISCOVERY_URL: process.env.LIONS_OIDC_DISCOVERY_URL,
  LIONS_OIDC_CLIENT_ID: process.env.LIONS_OIDC_CLIENT_ID,
  LIONS_OIDC_CLIENT_SECRET: process.env.LIONS_OIDC_CLIENT_SECRET,
  LIONS_OIDC_REDIRECT_URI: process.env.LIONS_OIDC_REDIRECT_URI,
  LIONS_OIDC_SCOPES: process.env.LIONS_OIDC_SCOPES,
  LIONS_OIDC_AUDIENCE: process.env.LIONS_OIDC_AUDIENCE,
  LIONS_OIDC_PROVIDER_LABEL: process.env.LIONS_OIDC_PROVIDER_LABEL,
  LIONS_API_BASE_URL: process.env.LIONS_API_BASE_URL,
  LIONS_API_KEY: process.env.LIONS_API_KEY,
  LIONS_API_ACCESS_TOKEN: process.env.LIONS_API_ACCESS_TOKEN,
  LIONS_API_DISTRICT_CODE: process.env.LIONS_API_DISTRICT_CODE,
  LIONS_API_MULTI_DISTRICT_CODE: process.env.LIONS_API_MULTI_DISTRICT_CODE,
  LIONS_WEBHOOK_SECRET: process.env.LIONS_WEBHOOK_SECRET,
  LIONS_PORTAL_LOGIN_URL: process.env.LIONS_PORTAL_LOGIN_URL,
  LIONS_PORTAL_DATA_URL: process.env.LIONS_PORTAL_DATA_URL,
  LIONS_PORTAL_USERNAME: process.env.LIONS_PORTAL_USERNAME,
  LIONS_PORTAL_PASSWORD: process.env.LIONS_PORTAL_PASSWORD,
  LIONS_PORTAL_DISTRICT_CODE: process.env.LIONS_PORTAL_DISTRICT_CODE,
  LIONS_BLOG_BASE_URL: process.env.LIONS_BLOG_BASE_URL,
  LIONS_BLOG_PATH: process.env.LIONS_BLOG_PATH,
  LIONS_BLOG_USER_AGENT: process.env.LIONS_BLOG_USER_AGENT,
  LIONS_BLOG_CONCURRENCY: process.env.LIONS_BLOG_CONCURRENCY,
  LIONS_BLOG_MAX_POSTS: process.env.LIONS_BLOG_MAX_POSTS,
  LIONS_BLOG_AUTOPUBLISH: process.env.LIONS_BLOG_AUTOPUBLISH,
  SECRET_ENCRYPTION_KEY: process.env.SECRET_ENCRYPTION_KEY,
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
  VAPID_SUBJECT: process.env.VAPID_SUBJECT,
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
});

export const env = parsed;

/**
 * Development-only admin auth bypass.
 *
 * Returns true ONLY outside production AND when ADMIN_AUTH_BYPASS=1.
 * It can NEVER be true in a production deployment, regardless of the
 * env var or any cookie — this permanently closes the public admin
 * backdoor that the old `/crm` cookie shortcut created. Use for local
 * development only.
 */
export function isDevAuthBypass(): boolean {
  return process.env.NODE_ENV !== 'production' && parsed.ADMIN_AUTH_BYPASS === '1';
}

/**
 * True only on the LIVE production deployment.
 *
 * Vercel builds preview/branch deploys with NODE_ENV=production, so we
 * prefer VERCEL_ENV (which is 'preview' for those) when it's present and
 * only fall back to NODE_ENV off Vercel. This lets preview URLs behave
 * like non-production while the real production domain stays locked down.
 */
export function isLiveProduction(): boolean {
  if (parsed.VERCEL_ENV) return parsed.VERCEL_ENV === 'production';
  return process.env.NODE_ENV === 'production';
}

/**
 * Whether the Lions sandbox sign-in route may run.
 *
 * Allowed off live production (local dev + Vercel preview/branch deploys),
 * or on live production only when LIONS_SANDBOX_ALLOW_PRODUCTION="true" is
 * explicitly set. The route still additionally requires the admin-only
 * sandbox_mode DB toggle, so this is defense-in-depth, not the sole gate.
 */
export function isLionsSandboxAllowed(): boolean {
  if (!isLiveProduction()) return true;
  return parsed.LIONS_SANDBOX_ALLOW_PRODUCTION === 'true';
}

export function requireSupabaseEnv() {
  if (!parsed.NEXT_PUBLIC_SUPABASE_URL || !parsed.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    throw new Error(
      'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and ' +
      'NEXT_PUBLIC_SUPABASE_ANON_KEY in your environment.',
    );
  }
  return {
    url: parsed.NEXT_PUBLIC_SUPABASE_URL,
    anonKey: parsed.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  };
}

export function isSupabaseConfigured() {
  return Boolean(parsed.NEXT_PUBLIC_SUPABASE_URL && parsed.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/**
 * Snapshot of how the Supabase env vars were reconciled at load time.
 * Useful for the diagnostics / integrations health UIs.
 */
export function getSupabaseEnvReport(): {
  urlRef: string | null;
  anonRef: string | null;
  serviceRoleRef: string | null;
  activeRef: string | null;
  urlMatchesAnon: boolean;
  serviceRoleMatches: boolean;
  fellBackToBaked: boolean;
} {
  const urlRef = refFromUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anonRef = refFromJwt(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const serviceRoleRef = refFromJwt(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const activeRef = refFromUrl(parsed.NEXT_PUBLIC_SUPABASE_URL);
  return {
    urlRef,
    anonRef,
    serviceRoleRef,
    activeRef,
    urlMatchesAnon: !!urlRef && !!anonRef && urlRef === anonRef,
    serviceRoleMatches: !!serviceRoleRef && serviceRoleRef === activeRef,
    fellBackToBaked: reconciled.fellBackToBaked,
  };
}

export const integrations = {
  supabase: isSupabaseConfigured(),
  supabaseAdmin: Boolean(parsed.SUPABASE_SERVICE_ROLE_KEY),
  razorpay: Boolean(parsed.RAZORPAY_KEY_ID && parsed.RAZORPAY_SECRET),
  resend: Boolean(parsed.RESEND_API_KEY),
  twilio: Boolean(parsed.TWILIO_ACCOUNT_SID && parsed.TWILIO_AUTH_TOKEN),
  openai: Boolean(parsed.OPENAI_API_KEY),
  canva: Boolean(parsed.CANVA_API_KEY || (parsed.CANVA_CLIENT_ID && parsed.CANVA_CLIENT_SECRET)),
  facebook: Boolean(parsed.META_ACCESS_TOKEN && parsed.FACEBOOK_PAGE_ID),
  instagram: Boolean(parsed.META_ACCESS_TOKEN && parsed.INSTAGRAM_BUSINESS_ID),
  linkedin: Boolean(parsed.LINKEDIN_ACCESS_TOKEN && parsed.LINKEDIN_ORGANIZATION_URN),
  ayrshare: Boolean(parsed.AYRSHARE_API_KEY),
  whatsappBusiness: Boolean(parsed.WHATSAPP_BUSINESS_TOKEN && parsed.WHATSAPP_BUSINESS_PHONE_ID),
  cloudinary: Boolean(parsed.CLOUDINARY_CLOUD_NAME && parsed.CLOUDINARY_API_KEY && parsed.CLOUDINARY_API_SECRET),
  upi: Boolean(parsed.UPI_VPA),
  phonepe: Boolean(parsed.PHONEPE_MERCHANT_ID && parsed.PHONEPE_SALT_KEY),
  lionsOidc: Boolean(parsed.LIONS_OIDC_ISSUER && parsed.LIONS_OIDC_CLIENT_ID && parsed.LIONS_OIDC_REDIRECT_URI),
  webPush: Boolean(parsed.VAPID_PUBLIC_KEY && parsed.VAPID_PRIVATE_KEY),
};

/**
 * Crawl-config overrides for the Lions newsroom blog sync, derived from
 * environment. Returns only the keys that are actually set so the library
 * defaults (src/lib/blog-sync/lions-newsroom.ts) fill in the rest.
 */
export function blogSyncEnvConfig(): Record<string, unknown> {
  const cfg: Record<string, unknown> = {
    baseUrl: parsed.LIONS_BLOG_BASE_URL,
    blogPath: parsed.LIONS_BLOG_PATH,
    articlePathPrefix: parsed.LIONS_BLOG_PATH.replace(/\/+$/, '') + '/',
  };
  if (parsed.LIONS_BLOG_USER_AGENT) cfg.userAgent = parsed.LIONS_BLOG_USER_AGENT;
  if (parsed.LIONS_BLOG_CONCURRENCY != null) cfg.concurrency = parsed.LIONS_BLOG_CONCURRENCY;
  if (parsed.LIONS_BLOG_MAX_POSTS != null) cfg.maxPosts = parsed.LIONS_BLOG_MAX_POSTS;
  return cfg;
}

export function blogSyncAutoPublish(): boolean {
  return parsed.LIONS_BLOG_AUTOPUBLISH === '1';
}
