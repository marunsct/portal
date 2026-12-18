import { api, page, type Route } from "./router";
import { homePage } from "@/src/pages/home";
import { visionPage } from "@/src/pages/vision";
import { productsPage } from "@/src/pages/products";
import { productPage } from "@/src/pages/product";
import { demoHubPage } from "@/src/pages/demo-hub";
import { demoLaunchPage } from "@/src/pages/demo-launch";
import { demoEndedPage } from "@/src/pages/demo-ended";
import { docsHomePage } from "@/src/pages/docs-home";
import { docPage } from "@/src/pages/doc";
import { pricingPage } from "@/src/pages/pricing";
import { companyPage } from "@/src/pages/company";
import { securityPage } from "@/src/pages/security";
import { helpPage } from "@/src/pages/help";
import { helpArticlePage } from "@/src/pages/help-article";
import { supportPage } from "@/src/pages/support";
import { changelogPage, changelogEntryPage } from "@/src/pages/changelog";
import { legalPage } from "@/src/pages/legal";
import * as demoStart from "@/src/api/demo-start";
import * as demoVerify from "@/src/api/demo-verify";
import * as demoStatus from "@/src/api/demo-status";
import * as demoEnd from "@/src/api/demo-end";
import * as demoExtend from "@/src/api/demo-extend";
import * as demoOpen from "@/src/api/demo-open";
import * as demoEnter from "@/src/api/demo-enter";
import * as support from "@/src/api/support";
import * as seo from "@/src/api/seo";
import * as healthz from "@/src/api/healthz";
import * as appsPage from "@/src/pages/apps";
import * as authSignIn from "@/src/api/auth-sign-in";
import * as authCallback from "@/src/api/auth-callback";
import * as authSignOut from "@/src/api/auth-sign-out";
import * as portalApps from "@/src/api/portal-apps";
import { maturaConfig } from "@/src/lib/matura";

/**
 * The signed-in page and its sign-in, only when the Matura integration is configured (MATURA_PORTAL_CLIENT_ID and
 * the rest, src/lib/matura.ts). Off, these addresses do not exist and every other page is unchanged. /apps is
 * answered by a handler, never the page cache, and is not in the sitemap.
 */
const maturaRoutes: Route[] = maturaConfig()
  ? [
      api("/apps", { GET: appsPage.GET }),
      api("/auth/sign-in", { GET: authSignIn.GET }),
      api("/auth/callback", { GET: authCallback.GET }),
      api("/auth/sign-out", { POST: authSignOut.POST }),
      api("/api/portal/apps", { GET: portalApps.GET }),
    ]
  : [];

export const routes: Route[] = [
  page("/", homePage),
  page("/vision", visionPage),
  page("/products", productsPage),
  page("/products/:slug", productPage),
  page("/demo", demoHubPage),
  page("/demo/ended", demoEndedPage),
  page("/demo/:slug", demoLaunchPage),
  page("/docs", docsHomePage),
  page("/docs/*rest", docPage),
  page("/pricing", pricingPage),
  page("/company", companyPage),
  page("/security", securityPage),
  page("/help", helpPage),
  page("/help/:slug", helpArticlePage),
  page("/support", supportPage),
  page("/changelog", changelogPage),
  page("/changelog/:slug", changelogEntryPage),
  page("/legal/:slug", legalPage),
  ...maturaRoutes,

  api("/api/demo/start", { POST: demoStart.POST }),
  api("/api/demo/verify", { GET: demoVerify.GET, HEAD: demoVerify.GET }),
  api("/api/demo/status", { GET: demoStatus.GET }),
  api("/api/demo/end", { POST: demoEnd.POST }),
  api("/api/demo/extend", { POST: demoExtend.POST }),
  api("/api/demo/open", { GET: demoOpen.GET }),
  api("/api/demo/enter", { GET: demoEnter.GET }),
  api("/api/support", { POST: support.POST }),
  api("/healthz", { GET: healthz.GET, HEAD: healthz.GET }),
  api("/sitemap.xml", { GET: seo.sitemap }),
  api("/robots.txt", { GET: seo.robots }),
];
