/**
 * Everything the owner is likely to change lives here: names, domains, emails,
 * prices, demo limits. Nothing else in the codebase hard-codes these strings.
 *
 * Values that must differ between deployments (secrets, hostnames) are read from
 * environment variables at runtime with the defaults below. See .env.example.
 */

// Works in the browser bundle too, where `process` does not exist.
const env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {};

export const company = {
  // "Own the kernel": control every layer, host all of it yourself, use local AI.
  name: "OwnKern",
  legalName: "OwnKern K.K.",
  tagline: "Own every layer. Run it on your hardware.",
  shortPitch:
    "Self-hosted software for developers and companies that want to control everything: build tested software with local AI, design agents you can take anywhere, and make any app enterprise-ready with identity and multi-tenancy. Offline-licensed, no telemetry, no lock-in.",
  founded: 2026,
  location: "Tsukuba, Japan",
  // Public contact addresses. Change these before going live.
  emails: {
    hello: "hello@ownkern.example",
    sales: "sales@ownkern.example",
    support: "support@ownkern.example",
    security: "security@ownkern.example",
  },
  github: "https://github.com/marunsct",
  // Public domain the portal is served from. Used in canonical links and metadata.
  domain: env.PUBLIC_DOMAIN ?? "ownkern.example",
};

/** Demo hosts: one hostname per product, under the demo sub-zone. */
export const demo = {
  zone: env.DEMO_ZONE ?? `demo.${company.domain}`,
  scheme: env.DEMO_SCHEME ?? "https",
  sessionMinutes: Number(env.DEMO_SESSION_MINUTES ?? 45),
  /** One extension per session, in minutes; 0 turns the "add time" button off. */
  extendMinutes: Number(env.DEMO_EXTEND_MINUTES ?? 15),
  maxConcurrent: Number(env.DEMO_MAX_CONCURRENT ?? 5),
  requireEmail: (env.DEMO_REQUIRE_EMAIL ?? "false") === "true",
  cookieName: "ownkern_demo",
  hosts: {
    devflow: "devflow",
    agentcanvas: "canvas",
    matura: "matura",
    // Keycloak for the Matura demo; not a product, but needs a host of its own.
    id: "id",
  } as const,
};

/**
 * The signed-in page /apps: people of a Matura organisation sign in with Matura and open their apps. Off unless
 * MATURA_PORTAL_CLIENT_ID is set; every other setting (client secret, issuer, addresses, PORTAL_SESSION_SECRET) is
 * read on the server only, in src/lib/matura.ts. See .env.example and docs/OPERATIONS.md.
 */
export const maturaPortal = {
  /** The Matura organisation whose portal this site is, when MATURA_ORGANISATION is not set. */
  defaultOrganisation: "demo",
  navLabel: "My apps",
  scope: "openid profile email",
  /** A session ends after this long without a visit... */
  sessionIdleMinutes: 120,
  /** ...and after this long in any case (sooner when Matura's own session ends). */
  sessionMaxHours: 12,
};

export function demoUrl(product: keyof typeof demo.hosts): string {
  return `${demo.scheme}://${demo.hosts[product]}.${demo.zone}/`;
}

/** Plans shown on /pricing. Prices are placeholders until the owner sets them. */
export const plans = [
  {
    id: "community",
    name: "Community",
    price: "Free",
    period: "on your own machine, single user",
    summary: "Free for developers: build, test and evaluate with any product, and run it in production as an individual or a non-profit. Companies need a paid plan for production use.",
    includes: [
      "One of your machines and one user per product",
      "Every feature except SSO, SCIM, audit export and HA",
      "Online demos to try before you install, and the help centre",
      "30–45 day evaluation licence on request for a full POC",
    ],
    cta: { label: "Start with the demos", href: "/demo" },
  },
  {
    id: "team",
    name: "Team",
    price: "from ¥180,000",
    period: "per product, per server you run it on, per year",
    summary: "A licence for one product on one of your own servers, for a team that wants updates and an engineer to email.",
    includes: [
      "One product on one of your GPU servers, up to 10 users",
      "Images from the private registry; offline licence file",
      "Updates and security fixes for the term",
      "Email support in Japanese or English, two business days",
    ],
    cta: { label: "Request a licence", href: "/support?topic=licence&plan=team" },
  },
  {
    id: "business",
    name: "Business",
    price: "from ¥900,000",
    period: "per year, suite",
    summary: "Licences for the suite on up to three of your own servers, with Matura for identity, multi-tenancy, audit and evidence.",
    includes: [
      "DevFlow and AgentCanvas on up to three of your GPU servers",
      "Matura: SSO/SCIM, multi-tenancy, hash-chained audit",
      "Per-run evidence packs: acceptance results, decisions, model provenance",
      "Priority support, next business day, named engineer",
    ],
    featured: true,
    cta: { label: "Talk to sales", href: "/support?topic=sales&plan=business" },
  },
  {
    id: "enterprise",
    name: "Enterprise",
    price: "from ¥2,500,000",
    period: "per year",
    summary: "Regulated and public-sector deployments: air-gapped, high availability, procurement-ready.",
    includes: [
      "Unlimited servers in your environment, HA, dev and staging licences",
      "DS-920 and Japan control packs (ISMS, 3省2, FISC)",
      "Air-gapped bundle, escrow of unreleased work",
      "Contractual SLA, 24/7 for severity 1; SIer delivery available",
    ],
    cta: { label: "Contact us", href: "/support?topic=sales&plan=enterprise" },
  },
] as const;

export const supportTargets = [
  { plan: "Community", channel: "Help centre, support form", firstResponse: "Best effort" },
  { plan: "Team", channel: "Email, support form", firstResponse: "2 business days" },
  { plan: "Business", channel: "Email, named engineer, video call", firstResponse: "Next business day" },
  { plan: "Enterprise", channel: "Dedicated channel, phone for severity 1", firstResponse: "Per contract, 24/7 for S1" },
];
