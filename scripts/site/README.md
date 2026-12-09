# scripts/site

Local tools that keep the public site (`site/`) honest and shareable. The site itself stays a static
folder with no build step; these scripts only produce files that are committed into it, and check it.

## How the pieces connect

```
 banner/banner.html ──(Chrome, headless)──> render-banner.mjs ──> site/assets/og-banner.png      1200x630
   (+ site/assets/onadiet-mark.png)                           └─> site/assets/social-preview.png 1280x640
                                                                     │
 docs/guide/*.md ──┐                                                 │ declared + real size, no alpha
 packages/*/package.json ──┼─> build-llms.mjs ──> site/llms.txt      │
 site/*.html ──────┘                 │                               │
                                     └──────────┐                    │
                                                ▼                    ▼
 site/*.html, sitemap.xml, robots.txt, _headers ──> check-site.mjs ──> exit 0, or one line per problem
```

Shared helpers: `html.mjs` (tag scanner), `png.mjs` (PNG structure reader), `opaque.mjs` (alpha strip).
`html.mjs` cuts every comment and `<script>` element out in one left-to-right pass before it reads tags: a
comment ends at the first `-->` or `--!>`, a script at the first `</script` followed by whitespace, `/` or `>`,
and an unterminated one runs to the end of the page. It never rescans its own output, so a commented-out or
scripted tag never counts and text on either side of a cut is never read as new markup.

## render-banner.mjs

```
node scripts/site/render-banner.mjs
```

Opens `banner/banner.html` in the locally installed Chrome (headless, window at the exact target size,
device scale 1, no scrollbars), then strips any alpha channel so each file is opaque RGB. The raw screenshot is deleted before each Chrome run, and the final PNG is asserted whole, opaque and exactly the target size (otherwise the tool throws). It writes:

- `site/assets/og-banner.png` (1200x630): the `og:image` and `twitter:image` of every page.
- `site/assets/social-preview.png` (1280x640): upload by hand in the GitHub repository's Settings, Social
  preview.

Both come from one design: all text sits in a centred 1000x480 safe area, so neither size crops it.
Chrome is found at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; set `CHROME_BIN` to use
another. No browser-automation dependency is installed; `sharp` is resolved from `packages/image` (run `pnpm install`; without it the tool stops with "sharp not found").

The banner uses the system font stack, so glyph shapes depend on the OS. The committed PNGs were rendered
on macOS; render on macOS to reproduce them byte for byte (two runs there give identical files). This tool
is on demand and local: the PNGs are committed, and CI never runs Chrome.

## build-llms.mjs

```
node scripts/site/build-llms.mjs            # writes site/llms.txt
node scripts/site/build-llms.mjs --stdout   # prints it
```

Generates `site/llms.txt` (the llmstxt.org index for agents) from tracked sources only; never edit the
file by hand. The one-line summary is the `description` of the `onadiet` CLI package; the short paragraph is
the home page's meta description. Sections: Docs (each `docs/guide/*.md`: H1 title and first sentence),
Packages (every non-private `packages/*/package.json`: name, description, npm URL), Site (each page's title,
meta description, canonical URL: the clean form without `.html`) and Source (the repository URL from the CLI package). Output is
deterministic. Backticks are stripped from every summary and description. `site/_headers` serves `/llms.txt` with `X-Robots-Tag: noindex`.

## check-site.mjs

```
pnpm run check:site
```

(`node scripts/site/check-site.mjs` directly.)

Pure Node, no browser. Prints one line per problem and exits 1, or prints `site checks passed` and exits 0.
Any file it cannot read or parse is a problem. Pages are the top-level `site/*.html` files only (subfolders are not scanned). Messages are prefixed with
the file; what they mean:

| Message                                                                                                                                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<file>: cannot read (...)`                                                                                                            | The file is missing or unreadable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `expected exactly one <title>` / `meta description` / `canonical link`                                                                 | Zero or several of it, or `... is empty`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `canonical is X, expected Y`                                                                                                           | The canonical is not the page's clean URL: `https://onadiet.pages.dev/` for the home page, `https://onadiet.pages.dev/why` for `why.html` (the host redirects `/why.html` to `/why`, so `.html` is rejected).                                                                                                                                                                                                                                                                                                                                  |
| `og:url is X, expected it to equal the canonical Y`                                                                                    | `og:url` and the canonical must be the same URL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `expected exactly one <meta KEY>, found N`                                                                                             | A link-preview tag is missing or duplicated (the ten `og:*` / `twitter:*` keys; `og:*` must use `property=`, Twitter ones may use `name=` or `property=`).                                                                                                                                                                                                                                                                                                                                                                                     |
| `twitter:card is "X", expected summary_large_image`                                                                                    | Wrong card type.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `twitter:image differs from og:image`                                                                                                  | The two must be the same URL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `og:image origin A differs from og:url origin B`                                                                                       | The image is served from another origin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `og:image path ... is outside site/` / `file ... cannot be read`                                                                       | The image URL does not map to a file under `site/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `og:image file ...: not a PNG`, `truncated PNG`, `corrupt PNG`, `trailing bytes`                                                       | The file is not a whole PNG: signature, IHDR first with a valid size, bit depth and colour type, valid CRCs, consecutive IDATs before IEND, nothing after IEND, and pixel data that inflates to exactly the size the header implies (an interlaced image only has to inflate; its per-pass sizes are not checked). A header that declares more than 256 MiB of pixel data is refused without inflating anything (`PNG declares W×H, more pixel data than the check will inflate`), so a small file cannot make the check decompress gigabytes. |
| `og:image file ... has an alpha channel`                                                                                               | Alpha colour type, or any tRNS chunk (transparency for palette, grey and RGB images); render again.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `og:image declares AxB but FILE is CxD`                                                                                                | The declared width and height differ from the real ones.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `og:image file ... is larger than 5 MB`                                                                                                | Too big for link previews.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `JSON-LD block N is not valid JSON`                                                                                                    | Structured data that does not parse.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `JSON-LD uses disallowed type T` / `markup (microdata/RDFa) uses disallowed type T`                                                    | Only WebSite, Organization, BreadcrumbList and VideoObject are allowed, in JSON-LD, `itemtype` or `typeof`.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `JSON-LD: the home page has no WebSite` / `no Organization`, `... has no name` / `alternateName` / `logo`, `sameAs does not include U` | The home page must declare a WebSite (name, alternateName) and an Organization (name, logo, sameAs with the repository and npm URLs). Commented-out blocks do not count.                                                                                                                                                                                                                                                                                                                                                                       |
| `sitemap.xml: contains <priority>` / `<lastmod>`                                                                                       | Neither is wanted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sitemap.xml: missing page U` / `lists U, which is not a page canonical`                                                               | The sitemap must list exactly the pages' canonical URLs, once each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `robots.txt: no "Sitemap: ..." line`                                                                                                   | The absolute sitemap URL is not declared.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `llms.txt: stale (run ...)`                                                                                                            | It differs from `build-llms.mjs` output; regenerate it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `_headers: /llms.txt is not marked "X-Robots-Tag: noindex"`                                                                            | The noindex rule is missing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `404.html: cannot read (...)` / `404.html: no <meta name="robots" content="noindex">`                                                  | The not-found page is missing (the host would then answer 200 with the home page for any unknown path) or could be indexed. It is the one `.html` file the page rules skip.                                                                                                                                                                                                                                                                                                                                                                    |
| `<file>: could not be checked` / `check-site crashed`                                                                                  | An unexpected failure; treated as a failure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Known limits are in the script's header comment (a tag scanner rather than a DOM; it proves the banner is a
whole opaque PNG of the declared size, not that it looks right).

## Tests

```
pnpm run test:site
```

(`node --test tests/scripts/site/*.test.mjs` directly; pass the files, not the folder.)

`png.mjs`, `html.mjs`, the llms generator and the pure checks need only Node. The tests that build an RGBA
image or strip alpha (`render-banner.test.mjs`, one case in `check-site.test.mjs`) load `sharp` from
`packages/image`, so run `pnpm install` first; without it they fail with "sharp not found". `png-fixtures.mjs`
builds synthetic PNGs for the tests. `check-site.test.mjs` runs the gate on the real `site/`, then on a temp copy per
planted defect (and on legitimate variations that must still pass). CI's `check` job runs `pnpm run test:site`
and `pnpm run check:site` after install, on Node 22 and 24, so both are required checks on every pull request, and
`pnpm run check` runs them locally. (A push to `main` that touches only `site/` or `assets/` skips CI; its pull
request already ran them.) Chrome never runs in CI.
