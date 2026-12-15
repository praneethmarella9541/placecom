import type { Metadata } from "next";
import Link from "next/link";

const SUPPORT_EMAIL = "info@thenucleus.in";

export const metadata: Metadata = {
  title: "Support | The Nucleus",
  description: "How to get help with The Nucleus, or reach the team.",
};

const linkClass =
  "font-semibold text-[var(--color-copper)] transition-colors hover:text-[var(--color-copper-hover)]";

export default function SupportPage() {
  return (
    <main className="min-h-screen bg-[var(--color-bg)] px-4 py-8 text-[var(--color-text)] sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl">
        <Link
          href="/"
          className="mb-6 inline-flex items-center gap-2 text-[15px] font-semibold text-[var(--color-copper)] transition-colors hover:text-[var(--color-copper-hover)]"
        >
          <span aria-hidden="true">&larr;</span> The Nucleus
        </Link>

        <article className="surface-card space-y-6 overflow-hidden rounded-[var(--radius-xl)] p-5 sm:p-8 lg:p-10">
          <header className="space-y-2">
            <h1 className="text-3xl font-semibold">Support</h1>
            <p className="text-[var(--color-text-muted,inherit)]">
              Questions, problems or feedback about The Nucleus? Email us and a person will reply.
            </p>
          </header>

          <section className="space-y-3">
            <h2 className="text-xl font-semibold">Contact us</h2>
            <p>
              You can contact us with any questions, problems or feedback about The Nucleus at:
            </p>
            <p>
              <strong>Prachemur Labs LLP</strong> (operating &ldquo;The Nucleus&rdquo;)
            </p>
            <p>
              Email:{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
                {SUPPORT_EMAIL}
              </a>
            </p>
            <p>
              Website:{" "}
              <a href="https://www.thenucleus.in/" className={linkClass}>
                https://www.thenucleus.in/
              </a>
            </p>
            <p>
              <strong>Registered address:</strong>
              <br />
              22&ndash;8&ndash;156/2B, Upadaya Nagar,
              <br />
              Tirupati &ndash; 517 501, Andhra Pradesh, India
            </p>
            <p>
              When you write, please use the email address you sign in with, and tell us what you
              were trying to do and what happened instead. A screenshot helps.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-xl font-semibold">Common requests</h2>
            <ul className="list-disc space-y-2 pl-5">
              <li>
                <strong>Can&apos;t sign in or see &ldquo;no access&rdquo;:</strong> your account
                needs to be added to a team by your workspace admin. Ask them first; if they have,
                email us.
              </li>
              <li>
                <strong>Forgot your password:</strong> use &ldquo;Forgot password?&rdquo; on the{" "}
                <Link href="/" className={linkClass}>
                  sign-in page
                </Link>
                .
              </li>
              <li>
                <strong>Delete your account or data:</strong> see{" "}
                <Link href="/account-deletion" className={linkClass}>
                  how to request deletion
                </Link>
                .
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <h2 className="text-xl font-semibold">Policies</h2>
            <p>
              <Link href="/privacy" className={linkClass}>
                Privacy Policy
              </Link>{" "}
              &middot;{" "}
              <Link href="/terms" className={linkClass}>
                Terms and Conditions
              </Link>
            </p>
          </section>
        </article>
      </div>
    </main>
  );
}
