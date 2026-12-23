# Robotaxi Codes

A community directory of Tesla Robotaxi referral links, hosted on GitHub Pages:
**https://parkersmithh.github.io/Robotaxi-Codes/**

Riders browse links, copy them, open them or pick one at random. There are no accounts. People ask to be listed through a GitHub issue form, and a maintainer reviews each request and adds it to [`data/referrals.json`](data/referrals.json).

Robotaxi Codes is an independent community site. It is not affiliated with, endorsed by or sponsored by Tesla, Inc.

- **Stack:** static HTML, Tailwind CSS 3 and vanilla JavaScript, built by a small Node script. There's no server, database or framework.
- **Data:** [`data/README.md`](data/README.md) explains the two data files and how to handle requests.
- **Design:** [DESIGN.md](DESIGN.md) lists the tokens and components. [PLAN.md](PLAN.md) holds the original migration plan.

## How it works

| Path | What it is |
| --- | --- |
| `data/program.json` | Tesla's program details ($10 / 15 / $150), the official link format rules and the posting switches. |
| `data/referrals.json` | The listings. The build validates every entry: official link format, no Tesla vehicle links, no duplicates, one listing per contributor. |
| `site/pages/`, `site/partials/` | Page sources. |
| `site/css/`, `site/tailwind.css` | Styles. |
| `public/` | Static files copied as-is: JS, images, fonts, icons. |
| `scripts/build.mjs` | Builds everything into `dist/`. |
| `.github/ISSUE_TEMPLATE/` | The forms for posting a referral, changing or removing a listing, and reporting one. |
| `.github/workflows/pages.yml` | On every push, runs the tests, builds and deploys to GitHub Pages. |

The directory runs in the browser. It keeps the same fair rules as before:

- **Recommended:** a rotation whose starting point moves every 6 hours.
- **Newest:** sorted by the date a contributor first listed.
- **Random:** one of 16 random starting points.
- **Get random referral:** picks with equal odds.

Copies and opens aren't tracked.

## Publishing (one-time setup)

In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**. After that, every push to `main` or `restart/robotaxi-codes-v2` publishes the site. Check progress in the **Actions** tab.

To use a custom domain later, add it under Settings → Pages, then set `siteUrl` in `site.config.json` to `https://<domain>`.

## Accepting referrals

Posting stays closed until Tesla's official Robotaxi referral link format and terms are confirmed. To open it, edit `data/program.json`:

1. Add the official link format to `allowed_link_rules`, e.g. `"host/path-prefix"`. Copy it from a real link the app shares; never guess.
2. Set `terms_verified` to `true` once someone has checked Tesla's terms and public sharing is allowed. Add `terms_url` and `sources`.
3. Set `submissions_enabled` to `true`.

Then handle the issues that arrive. The steps are in [`data/README.md`](data/README.md).

## Local development

You need Node 22.5 or later. Browser tests also need Microsoft Edge or Google Chrome installed.

```sh
npm install
npm test               # data checks, build into dist/, built-site checks
npm run test:browser   # Edge: sample data + real data, screenshots in test-results/screenshots
npm run preview        # build and serve at http://localhost:8790/Robotaxi-Codes/
```

The preview serves the site the way GitHub Pages does, under the `/Robotaxi-Codes/` path.
