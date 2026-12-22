import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "What cubebound.gg stores, who it is shared with, and how to get it deleted.",
  alternates: { canonical: "/privacy" },
};

/** The date the wording below last changed. Update it when the policy does. */
const LAST_UPDATED = "22 December 2026";

/** Where privacy requests go. Defined once — it appears four times below, and
 *  a policy that lists an address nobody reads is worse than no policy. */
const CONTACT = "contact@cubebound.gg";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold text-ink">
        {title}
      </h2>
      <div className="mt-2 space-y-3">{children}</div>
    </section>
  );
}

const linkClass = "underline underline-offset-2 hover:text-ink";

/**
 * The privacy policy.
 *
 * Written to describe what the code actually does, so it has to be updated
 * with the code rather than treated as boilerplate. Specifically: the cookie
 * list matches `THEME_COOKIE`, `CUBE_VIEW_COOKIE`, `CARDS_PER_ROW_COOKIE` and
 * `BACKUP_NOTICE_COOKIE`, plus the sign-in cookies — five kinds, which the
 * prose above the list also states, so adding one is an edit in two places
 * here. The names are written out rather than imported, so nothing breaks
 * when a constant changes and this list is the only thing tying them
 * together. "analytics" means the
 * Vercel Analytics component in the root layout plus the export events sent by
 * `recordExport` and `deck-export.tsx` and the `buy_click` event sent through
 * `src/lib/buy-click.ts` (docs/monitoring.md lists them and their
 * properties, and the paragraph below must name every property), and the deletion section points
 * at the self-serve button on /settings — which must stay in step with it, since
 * promising a button that isn't built, or building one this page never mentions,
 * would be the one genuinely dishonest thing this page could do. It also states
 * the one record that survives a deletion, the `moderation_log` row, because a
 * policy describing what the code does cannot imply every trace is gone.
 */
export default function PrivacyPolicy() {
  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-12 sm:px-6">
      <article className="text-sm leading-relaxed text-muted">
        <h1 className="text-3xl font-semibold text-ink">
          Privacy Policy
        </h1>
        <p className="mt-2 text-xs text-subtle">Last updated {LAST_UPDATED}</p>

        <p className="mt-6">
          cubebound.gg is a free, unofficial fan project for building and
          drafting Riftbound cubes. It is run by one person. This page describes
          everything it stores about you, in plain language.
        </p>
        <p className="mt-3 font-medium text-ink">
          We do not sell your data or use tracking or advertising cookies.
          The only advertising is affiliate links to buy cards, or a whole
          cube, on TCGplayer, described below.
        </p>

        <Section title="What we store">
          <p>If you create an account, we store:</p>
          <ul className="ml-5 list-disc space-y-1">
            <li>
              <strong className="font-medium">Your email address</strong>, used
              only to sign you in and, rarely, to contact you about the site.
            </li>
            <li>
              <strong className="font-medium">Your username</strong>, which is
              public and appears in the address of every cube you make.
            </li>
            <li>
              <strong className="font-medium">The content you create</strong>:
              cubes, card lists, descriptions, primers, drafts and which cubes
              you follow.
            </li>
          </ul>
          <p>
            Cubes you mark <em>public</em> are visible to anyone and are listed
            on Explore and in search engines. <em>Unlisted</em> cubes are not
            listed anywhere but can be opened by anyone who has the link, so
            treat that link as the only thing keeping them private.{" "}
            <em>Private</em> cubes are visible only to you.
          </p>
          <p>
            Cards from every cube, private ones included, are counted into
            site-wide statistics: how often each card is cubed, and which cards
            tend to be cubed together. Those figures are published as
            percentages only, and no cube or owner is ever named. A card&rsquo;s
            pairings appear only once it is in cubes belonging to at least five
            different people.
          </p>
          <p>
            We do not ask for your real name, address, phone number or payment
            details, because the site has no use for any of them.
          </p>
        </Section>

        <Section title="Cookies">
          <p>We set five kinds of cookie, all of them functional:</p>
          <ul className="ml-5 list-disc space-y-1">
            <li>
              <strong className="font-medium">Sign-in cookies</strong>, set by
              our authentication provider, which keep you logged in.
            </li>
            <li>
              <strong className="font-medium">
                <code className="font-mono text-xs">cubebound.theme</code>
              </strong>:
              whether you chose light or dark.
            </li>
            <li>
              <strong className="font-medium">
                <code className="font-mono text-xs">cubebound.cube-view2</code>
              </strong>:
              whether you prefer the list or image view of a cube.
            </li>
            <li>
              <strong className="font-medium">
                <code className="font-mono text-xs">
                  cubebound.cards-per-row
                </code>
              </strong>:
              how many card images you like on a row.
            </li>
            <li>
              <strong className="font-medium">
                <code className="font-mono text-xs">
                  cubebound.backup-notice
                </code>
              </strong>:
              that you dismissed the reminder to add a second way of signing
              in.
            </li>
          </ul>
          <p>
            None of these track you across other websites, and we do not use
            advertising cookies.
          </p>
        </Section>

        <Section title="Analytics">
          <p>
            We count page views using Vercel Analytics, which is cookieless and
            does not build a profile of you or follow you between sites. It
            records which pages are visited, not who visited them.
          </p>
          <p>
            We count exports the same way: downloading a cube for Draftmancer,
            downloading a pack image, or copying a drafted deck. A download
            records whether it came from the cube&rsquo;s owner, another
            signed-in player or a visitor, and a Draftmancer download also
            records how many players the file was sized for. A copied deck
            records whether it was the main deck or the sideboard. None of them
            names the cube or the account.
          </p>
          <p>
            We also count presses of a TCGplayer Buy link or of Buy this cube.
            Each records where on the site it was pressed (a card&rsquo;s page,
            a card&rsquo;s details, or a cube) and what it opened (a product
            page, a search, or a cube&rsquo;s main deck or whole list). It does
            not record which card or cube, or who pressed it.
          </p>
          <p>
            We may also record technical error reports when something breaks, to
            help fix it. These contain the error and the page it happened on.
          </p>
        </Section>

        <Section title="Who else is involved">
          <p>
            The site runs on services that necessarily see some of this data:
          </p>
          <ul className="ml-5 list-disc space-y-1">
            <li>
              <strong className="font-medium">Vercel</strong>: hosting and
              analytics.
            </li>
            <li>
              <strong className="font-medium">Supabase</strong>: the database
              and sign-in system, which stores your email address.
            </li>
            <li>
              <strong className="font-medium">Riot Games</strong>: card images
              are served directly from Riot&rsquo;s content network, so loading a
              page that shows cards makes a request to their servers.
            </li>
            <li>
              <strong className="font-medium">TCGplayer</strong>: a
              card&rsquo;s details, and each card&rsquo;s own page, include a
              link to buy it on TCGplayer, and a cube&rsquo;s page has a Buy
              button that sends its card list there. Both carry our affiliate
              code, so the site may earn a commission if you buy something.
              Nothing is sent to TCGplayer unless you click. Each click tells
              TCGplayer that the visit came from cubebound.gg and which kind of
              place on the site it came from (a card&rsquo;s own page, a
              card&rsquo;s details, or a cube&rsquo;s Buy button), not which
              page, card or cube you were looking at. The cube&rsquo;s Buy
              button sends the names and counts of its cards, and nothing else:
              not the cube&rsquo;s name, address or owner. TCGplayer and its
              affiliate network may set their own cookies on their site, under
              their own privacy policies. In return, the affiliate network
              tells us about purchases made through our links: when, how much,
              what was bought and our commission. It does not tell us who
              bought, and we keep none of the location details it includes.
            </li>
          </ul>
          <p>
            That is the complete list. We do not share your data with anyone
            else, and nobody buys it from us.
          </p>
        </Section>

        <Section title="Deleting your data">
          <p>
            You can delete any cube you have made at any time, from that
            cube&rsquo;s settings page. Deleting a cube deletes its cards, its
            change history and its followers.
          </p>
          <p>
            <strong className="font-medium text-ink">
              You can delete your whole account yourself,
            </strong>{" "}
            from your{" "}
            <Link href="/settings" className={linkClass}>
              settings page
            </Link>
            . It takes effect immediately and cannot be undone: your account,
            your cubes and their cards, your drafts and your follows all go.
            Copies other people have made of your cubes belong to them and stay.
          </p>
          <p>
            One record survives a deletion. We keep a log entry saying an
            account was deleted, holding the username, the date and a short
            summary of what it had, so that a cube disappearing from the site
            has an explanation later. It is not linked to your email address.
          </p>
          <p>
            To ask for a copy of what we hold about you, email{" "}
            <a href={`mailto:${CONTACT}`} className={linkClass}>
              {CONTACT}
            </a>{" "}
            from the address you signed up with.
          </p>
        </Section>

        <Section title="Children">
          <p>
            The site is not directed at children under 13, and we do not
            knowingly collect their information. If you believe a child has
            created an account, email {CONTACT} and we will remove it.
          </p>
        </Section>

        <Section title="Changes">
          <p>
            If this policy changes in a way that affects what we collect or who
            sees it, the date at the top will change and the change will be
            noted here. The site is small enough that this should be rare.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            Questions, requests or complaints:{" "}
            <a href={`mailto:${CONTACT}`} className={linkClass}>
              {CONTACT}
            </a>
            .
          </p>
        </Section>

        <p className="mt-10 border-t border-line pt-6 text-xs text-subtle">
          cubebound.gg is not endorsed by Riot Games and does not reflect the
          views or opinions of Riot Games or anyone officially involved in
          producing or managing Riot Games properties. See also our{" "}
          <Link href="/guides/riftbound-cube-drafting" className={linkClass}>
            guide to cube drafting
          </Link>
          .
        </p>
      </article>
    </div>
  );
}
