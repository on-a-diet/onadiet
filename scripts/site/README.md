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

## render-banner.mjs

```
node scripts/site/render-banner.mjs
```

Opens `banner/banner.html` in the locally installed Chrome (headless, window at the exact target size,
device scale 1, no scrollbars), then strips any alpha channel so each file is opaque RGB. It writes:

- `site/assets/og-banner.png` (1200x630): the `og:image` and `twitter:image` of every page.
- `site/assets/social-preview.png` (1280x640): upload by hand in the GitHub repository's Settings, Social
  preview.

Both come from one design: all text sits in a centred 1000x480 safe area, so neither size crops it.
Chrome is found at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; set `CHROME_BIN` to use
another. No browser-automation dependency is installed; `sharp` is resolved from `packages/image`.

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
meta description, canonical URL) and Source (the repository URL from the CLI package). Output is
deterministic. `site/_headers` serves `/llms.txt` with `X-Robots-Tag: noindex`.

## check-site.mjs

```
node scripts/site/check-site.mjs
```

Pure Node, no browser. Prints one line per problem and exits 1, or prints `site checks passed` and exits 0.
Any file it cannot read or parse is a problem. Pages are every `site/*.html`. Messages are prefixed with
the file; what they mean:

| Message                                                                          | Meaning                                                                                                                       |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `<file>: cannot read (...)`                                                      | The file is missing or unreadable.                                                                                            |
| `expected exactly one <title>` / `meta description` / `canonical link`           | Zero or several of it, or `... is empty`.                                                                                     |
| `canonical is X, expected Y`                                                     | The canonical is not the absolute `https://onadiet.pages.dev` URL of the page's own path.                                     |
| `expected exactly one <meta KEY>, found N`                                       | A link-preview tag is missing or duplicated (the ten `og:*` / `twitter:*` keys; Twitter ones may use `name=` or `property=`). |
| `twitter:card is "X", expected summary_large_image`                              | Wrong card type.                                                                                                              |
| `twitter:image differs from og:image`                                            | The two must be the same URL.                                                                                                 |
| `og:image origin A differs from og:url origin B`                                 | The image is served from another origin.                                                                                      |
| `og:image path ... is outside site/` / `file ... cannot be read`                 | The image URL does not map to a file under `site/`.                                                                           |
| `og:image file ...: not a PNG`, `truncated PNG`, `corrupt PNG`, `trailing bytes` | The file is not a whole PNG (signature, IHDR first, valid CRCs, IEND last).                                                   |
| `og:image file ... has an alpha channel`                                         | Alpha colour type (or palette with tRNS); render again.                                                                       |
| `og:image declares AxB but FILE is CxD`                                          | The declared width and height differ from the real ones.                                                                      |
| `og:image file ... is larger than 5 MB`                                          | Too big for link previews.                                                                                                    |
| `JSON-LD block N is not valid JSON`                                              | Structured data that does not parse.                                                                                          |
| `JSON-LD uses disallowed type T`                                                 | Only WebSite, Organization, BreadcrumbList and VideoObject are allowed.                                                       |
| `sitemap.xml: contains <priority>` / `<lastmod>`                                 | Neither is wanted.                                                                                                            |
| `sitemap.xml: missing page U` / `lists U, which is not a page canonical`         | The sitemap must list exactly the pages' canonical URLs, once each.                                                           |
| `robots.txt: no "Sitemap: ..." line`                                             | The absolute sitemap URL is not declared.                                                                                     |
| `llms.txt: stale (run ...)`                                                      | It differs from `build-llms.mjs` output; regenerate it.                                                                       |
| `_headers: /llms.txt is not marked "X-Robots-Tag: noindex"`                      | The noindex rule is missing.                                                                                                  |
| `<file>: could not be checked` / `check-site crashed`                            | An unexpected failure; treated as a failure.                                                                                  |

Known limits are in the script's header comment (a tag scanner rather than a DOM; it proves the banner is a
whole opaque PNG of the declared size, not that it looks right).

## Tests

```
node --test tests/scripts/site/*.test.mjs
```

Each file also runs alone. `check-site.test.mjs` runs the gate on the real `site/`, then on a temp copy per
planted defect (and on legitimate variations that must still pass). Once wired into CI, `check-site` and
these tests run there; Chrome never does.
