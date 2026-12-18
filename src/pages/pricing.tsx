import type { Page, PageContext } from "@/src/server/page";
import Link from "@/src/ui/Link";
import { PageHeader } from "@/src/ui/PageHeader";
import { plans, supportTargets } from "@/site.config";
import styles from "./pricing.module.css";


const delivery = [
  {
    title: "A licence key, verified offline",
    body: "Your licence is a signed file naming the product, your organisation, the seat count and the expiry. The product checks the signature at start and never contacts us to do it.",
  },
  {
    title: "Images from a private registry",
    body: "Container images are published to a registry only licensed customers can pull from, with per-customer credentials you can rotate. Helm charts and Compose bundles come from the same place.",
  },
  {
    title: "Updates on your schedule",
    body: "Releases follow semantic versions with a public changelog. Security advisories go to the contacts on your account. You decide when to upgrade.",
  },
  {
    title: "Source you can read",
    body: "DevFlow and AgentCanvas are source-available under the Business Source License 1.1, and each version becomes Apache-2.0 four years after its release. Matura's core, SDKs and conformance CLI are Apache-2.0. Your security team can audit everything before you sign; Enterprise adds escrow for unreleased work.",
  },
  {
    title: "Air-gapped installs",
    body: "Enterprise customers receive an offline bundle: images, charts, documentation and checksums, installable on a network with no internet access.",
  },
  {
    title: "A continuity guarantee",
    body: "Every paid licence is covered by source-code escrow, and production never stops at licence expiry. Your ability to run what you built does not depend on our company surviving.",
  },
  {
    title: "Buy direct or through your integrator",
    body: "Regulated and public-sector customers usually buy through a systems integrator. Our partner programme packages the suite with hardware sizing, model setup and Japanese-language support.",
  },
  {
    title: "Your customers are never metered",
    body: "Licences count your named users, not your tenants, your end users or your model calls. Matura in particular is priced so that growing your customer base costs you nothing extra.",
  },
];

export const pricingPage: Page = {
  meta: {
  title: "Pricing and licensing",
  description: "Self-hosted licences for DevFlow, AgentCanvas and Matura: evaluation, team, business and enterprise plans.",
},
  render: (ctx: PageContext) => {
  return (
    <>
      <PageHeader
        kicker="Pricing and licensing"
        title="You buy the licence. You host it."
        lede="Every plan is a licence for the software. You install and run it in your own environment: your servers, your cloud account or an air-gapped network. We do not host it for you. Start free with the Community edition, then pay per server you run it on, not per token or per seat, so wider use of agents never raises your bill. Licences are signed files checked offline. Prices are starting points; final quotes depend on the number of servers and the support level."
      />

      <section className="section">
        <div className={`container ${styles.plans}`}>
          {plans.map((p) => (
            <div key={p.id} className={`${styles.plan} ${"featured" in p && p.featured ? styles.featured : ""}`}>
              <h2>{p.name}</h2>
              <p className={styles.price}>
                <span>{p.price}</span>
                {p.period && <span className={styles.period}>{p.period}</span>}
              </p>
              <p className={styles.summary}>{p.summary}</p>
              <ul className={styles.includes}>
                {p.includes.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
              <Link href={p.cta.href} className={`btn ${"featured" in p && p.featured ? "btn--primary" : "btn--ghost"}`}>
                {p.cta.label}
              </Link>
            </div>
          ))}
        </div>
        <p className="container muted small" style={{ marginTop: 20 }}>
          Prices in Japanese yen, excluding tax. Academic, non-profit and open-source maintainer discounts are available on request.
        </p>
      </section>

      <section className="section section--paper">
        <div className="container">
          <p className="kicker">How self-hosted software is delivered and kept honest</p>
          <h2 style={{ maxWidth: "24ch" }}>What you get besides the software.</h2>
          <div className="rows" style={{ marginTop: 32 }}>
            {delivery.map((d) => (
              <div key={d.title} className="row">
                <h3 style={{ fontSize: "1.2rem" }}>{d.title}</h3>
                <p>{d.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container split">
          <div>
            <p className="kicker">Support</p>
            <h2>Response targets by plan.</h2>
          </div>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Channel</th>
                  <th>First response</th>
                </tr>
              </thead>
              <tbody>
                {supportTargets.map((s) => (
                  <tr key={s.plan}>
                    <td>{s.plan}</td>
                    <td>{s.channel}</td>
                    <td>{s.firstResponse}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="section section--rule">
        <div className="container split">
          <div>
            <p className="kicker">Questions about licensing</p>
            <h2>The short answers.</h2>
          </div>
          <div className="prose">
            <h3>Is the source code available?</h3>
            <p>
              You can read the source before you buy: DevFlow's repository is public, and we give read access to AgentCanvas and Matura on request while their repositories are unpublished. DevFlow and AgentCanvas use the Business Source License 1.1: free for anyone to develop, test and evaluate, free in production for individuals and non-profits, and every company needs a commercial licence to use them in production. Each version converts to Apache-2.0 after four years. Matura's core is Apache-2.0. Enterprise customers can also have unreleased work held in escrow. You can review the code, run it
              whatever happens to us, and fork any release once it has converted.
            </p>
            <h3>What happens when a licence expires?</h3>
            <p>
              The software keeps running. You lose access to new images and to support until it is renewed. We do not
              build kill switches into products our customers depend on.
            </p>
            <h3>Can I run it for more than one customer?</h3>
            <p>
              Yes. Matura exists precisely so one installation serves many tenants. Service providers running the suite
              for their own clients need a reseller agreement; ask sales.
            </p>
            <h3>Do you host the software for us?</h3>
            <p>
              No. You pay for the product, not for hosting. Every product runs in your own environment, on your
              servers or your own cloud account, and your data never passes through us. We supply the software,
              updates and support. The online demos on this site exist only so you can try the products before you
              install them.
            </p>
          </div>
        </div>
      </section>
    </>
  );
  },
};
