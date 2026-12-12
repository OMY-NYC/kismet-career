# Kismet Career

A free, quick career-fit quiz (about 7 minutes, ~50 one-tap questions) that shows your career strengths, what's draining you, whether to change team, job, company, or industry, and which jobs fit you. Live at **https://kismetcareer.com**.

## What's here

| Path | What it is |
|---|---|
| `public/index.html` | The whole quiz site in one static file. All scoring runs in the browser; answers stay in `localStorage`. |
| `public/og-image.png` | Social share image. |
| `public/robots.txt`, `public/sitemap.xml` | SEO files. |
| `worker/worker-mail.js` | Cloudflare Worker for `kismetcareer.com/api/*`: emails the report (Resend) and adds subscribers to the Kit newsletter. |

## Hosting

- The site runs as a Cloudflare Worker named `yl` with the files in `public/` uploaded as static assets. `www` redirects to the root domain.
- The mail Worker needs these settings in Cloudflare (Worker → Settings → Variables and secrets). **Never commit their values:**
  - `RESEND_API_KEY` (secret)
  - `KIT_API_KEY` (secret)
  - `FROM` (text), e.g. `Kismet Career <report@kismetcareer.com>`
  - `FEEDBACK_TO` (text)

## Credits

Job data from O*NET (U.S. Department of Labor, Employment and Training Administration, CC BY 4.0). Work-style items adapted from the public-domain IPIP.
