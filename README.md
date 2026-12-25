# Curio — a full-screen learning & discovery feed

Curio is a mobile-first, vertical reels-style reader. One lesson occupies the feed viewport; swipe, scroll, or use the arrow keys to move to the next idea. It combines a curated knowledge base, Wikipedia articles, RSS publisher previews, and fresh article metadata from GDELT.

This is a deployable starter product with a frontend and serverless backend. It is not a single-file demo.

**Quick backend setup:** [Firebase login, report archive, and AI cards](docs/BACKEND-SETUP.md).

## 1. Project structure

```text
curio-platform/
├── public/                    # Static frontend published by Netlify/Vercel
│   ├── index.html
│   ├── favicon.svg
│   ├── css/
│   │   ├── tokens.css         # Brand colours and design tokens
│   │   ├── app.css            # App shell, header, modals, responsive layout
│   │   └── reels.css          # Full-screen snap-scrolling lesson scenes
│   └── js/
│       ├── app.js             # UI state, scroll, feed and modal interactions
│       ├── api.js             # Frontend-to-backend requests
│       ├── render.js          # Reel template and safe HTML rendering
│       └── storage.js         # Local bookmarks
├── knowledge-base/            # Editorial seed content, one subject per file
│   ├── history.json
│   └── README.md
├── config/
│   └── feeds.json             # RSS sources, categories and GDELT search rules
├── server/
│   ├── feed-engine.mjs        # Shared aggregation, Wikipedia and AI logic
│   └── dev-server.mjs         # Local Node development server
├── api/
│   └── feed.mjs               # Vercel serverless endpoint
├── netlify/functions/
│   └── feed.cjs               # CommonJS Netlify adapter; dynamically imports shared ESM engine
├── docs/
│   └── CONTENT-RIGHTS.md      # Publishing and attribution notes
├── .env.example
├── netlify.toml
├── vercel.json
└── package.json
```

## 2. Run locally

Requirements: Node.js 22 or newer. No frontend build, framework, or npm package installation is required.

```bash
# from the curio-platform folder
cp .env.example .env
npm run dev
```

Open **http://localhost:3000**. On Windows PowerShell, copy the example with:

```powershell
Copy-Item .env.example .env
npm run dev
```

The `.env` file is loaded by the local Node server. Do not commit it. Without an AI key, Curio still works using source-provided snippets and curated fallback summaries. Live network feeds require outbound internet access.

To run checks:

```bash
npm run check
```

## 3. Deploy to Netlify

1. Push the entire `curio-platform` folder to a Git repository.
2. In Netlify, choose **Add new site → Import an existing project** and connect the repository.
3. Use the default settings from `netlify.toml`: publish directory `public`, functions directory `netlify/functions` (the Netlify entrypoint is `feed.cjs`; do not rename it to `.mjs`).
4. Add environment variables under **Site configuration → Environment variables** (see section 5).
5. Deploy. Netlify rewrites `/api/feed` to the `feed` function.

No build command is necessary for the frontend. The CommonJS Netlify adapter dynamically imports the shared ESM content engine. This avoids a CommonJS wrapper attempting to `require()` an `.mjs` file.

## 4. Deploy to Vercel

1. Import the Git repository into Vercel.
2. Keep the project root at this folder. `vercel.json` sets `public` as the output directory and deploys `api/feed.mjs` as the backend route.
3. Add the environment variables in **Project → Settings → Environment Variables**.
4. Deploy. The frontend calls `/api/feed` on the same domain.

Both deployment targets use the same shared backend implementation in `server/feed-engine.mjs`. The engine avoids top-level await so Netlify can bundle its CommonJS function adapter reliably.

## 5. Optional live AI summaries

The server can optionally use an OpenAI-compatible Chat Completions endpoint to turn live article source material into the fields used by a reel. This is separate from the scheduled Gemini Wikipedia-reel workflow documented in [`docs/BACKEND-SETUP.md`](docs/BACKEND-SETUP.md); that workflow uses the GitHub Actions secret `GEMINI_API_KEY` and does not require this optional server integration:

- `title`
- `hook` — a factual curiosity opener
- `gist` — a short summary
- `takeaways` — three short points
- `readMore` — the call-to-action label

Set these on the hosting provider (not in the `public/` folder). Replace the model example with a model identifier enabled for your API account:

| Variable | Example | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | `sk-...` | Secret API key, server-side only |
| `OPENAI_MODEL` | `your-model-id` | Model available to your API account |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Provider base URL; supports compatible endpoints |
| `AI_SUMMARIES_ENABLED` | `true` | Set `false` to disable AI summaries |
| `CURIO_CACHE_SECONDS` | `1800` | RSS cache lifetime in seconds |
| `CURIO_MAX_AI_SOURCE_CHARS` | `26000` | Maximum source text sent to the model per reel |

The model is instructed to use only the supplied text, not invent details, and return structured JSON. AI calls are cached in the running function instance to limit repeat requests. The API key is never sent to browser code.

**Cost control:** AI runs only when a reel has source text (Wikipedia HTML or an RSS description). Headline-only GDELT items are deliberately not sent to AI because a headline alone is not enough evidence for a reliable summary. Keep the source character limit modest and monitor provider usage.

## 6. Add knowledge-base topics

Edit `knowledge-base/history.json` and add an item to `items`. The required fields and an example are in `knowledge-base/README.md`.

The backend fetches the latest page content from Wikimedia's REST API, extracts readable text, and optionally summarises it with AI. The whole page HTML is retrieved; the text supplied to AI is capped by `CURIO_MAX_AI_SOURCE_CHARS` so very long pages do not produce unexpectedly large model requests. When external APIs fail, the locally authored hook and gist are used.

To create a new subject, make a separate file such as `knowledge-base/science.json`, then register it in `server/feed-engine.mjs`. The initial release keeps the knowledge base focused on History while the live news tabs cover Science, World, India and Sports.

## 7. Add or remove RSS sources

Edit `config/feeds.json`. Every feed has:

- a unique `id`
- a publisher `name`
- a Curio `category`
- the RSS/Atom `url`
- `enabled: true` or `false`
- a short description and a terms reminder

The server reads the publisher's feed title, link, publication date, image metadata (when supplied), and the short `description`/`summary` field. By default it does **not** crawl the publisher's article page or copy the full article. The original story opens on the publisher's site.

For a blog/publication where you have verified that full-text extraction and AI summarisation are permitted, you can opt in on that feed entry with `\"allowFullTextFetch\": true` and an exact `\"allowedArticleHosts\": [\"example.com\"]` host allowlist. This stays off by default. Redirects are followed only while they remain on the allowlist. The extracted text is sent to your configured AI provider and is not returned to the browser. Do not enable it just because an article is freely readable; check the publisher's terms first.

RSS endpoints and publisher policies can change. Failed sources are skipped so one broken feed does not take down the feed. Check licensing and display terms before public commercial use; see `docs/CONTENT-RIGHTS.md`.

## 8. Current news and sports discovery

The GDELT DOC 2.0 API is used as a no-key news-discovery layer for World, India, Science, Sports and Discovery. It provides article metadata such as headline, publisher URL, image, language/country and observed date. Curio labels these entries as **Headline preview** and links directly to the publisher; it does not pretend it has the full story or generate a factual summary from the headline alone.

GDELT source metadata is cached briefly. The RSS layer provides publisher-written summaries when a feed includes them.

The For You feed balances its category and publisher sources so a burst of recent stories from one outlet does not dominate consecutive reels.

## 9. Current capabilities and deliberate boundaries

- Full-viewport vertical reels with CSS scroll snapping, touch swipes, mouse wheel and keyboard controls.
- For You, History, Science, World, India, Sports and Discovery feeds.
- Wikipedia topic search; selecting a result generates a reel on demand.
- AI-assisted title, hook, gist and takeaway fields when configured, plus scheduled source-grounded learning cards.
- Publisher attribution and source links in every reel.
- Save/bookmark in browser local storage when signed out; optionally sync account bookmarks with Firebase.
- Viewed reels are remembered across all sections and skipped on later feed loads; reel numbers are stable across sections. Clear browser storage to replay them.
- For You draws from every topic feed, includes a month of indexed news, refreshes the sources when its current batch is exhausted, then cycles through older available items instead of showing an all-caught-up state.
- Graceful fallback if a feed or AI provider is unavailable.
- No article-page scraping, no paywall bypass and no automatic reproduction of full third-party articles.

Firebase is optional for public feed aggregation. Configure Firebase Authentication + Firestore to enable sign-in and cross-device bookmark sync.

## 10. Before launch

- Review all publisher terms for your intended use and switch off any feed that does not permit it.
- Set `CURIO_CONTACT_EMAIL` to a real contact email and `CURIO_SITE_NAME` to your production brand before launch; the server uses these in its outbound `User-Agent`.
- Review and update `public/privacy.html` for the site operator and applicable laws before enabling accounts; add terms before monetization.
- Add rate limiting to the API if you expect significant public traffic; the current cache is process-local and serverless instances may not share it.
- Monitor AI spend and adjust `CURIO_MAX_AI_SOURCE_CHARS`, model, cache TTL and page size.
- Add error monitoring and a durable shared cache (e.g. Redis/Upstash) when traffic grows.

## API routes

- `GET /api/feed?category=all&offset=0&limit=8` — returns reels.
- `GET /api/feed?action=health` — reports source count, knowledge-base size and AI-key availability (never returns the key).
- `GET /api/feed?action=wiki-search&q=nalanda` — searches Wikipedia.
- `GET /api/feed?action=wiki-one&title=Nalanda%20mahavihara` — builds a single Wikipedia reel.

## Backend services

For Firebase sign-in, synced bookmarks, scheduled report archiving, and source-grounded AI knowledge cards, follow [`docs/BACKEND-SETUP.md`](docs/BACKEND-SETUP.md). The scheduled archive and knowledge workflows use GitHub Actions; Firebase Cloud Functions and paid AI keys are not required.
