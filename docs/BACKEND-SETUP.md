# Curio backend setup

Curio keeps the feed API serverless and uses three persistence services with separate jobs:

- **GitHub Actions + versioned JSON** periodically harvests the public feed metadata and commits it to `data/report-archive.json`. The feed engine mixes those archived records into every relevant topic.
- **GitHub Actions + Hugging Face Inference Providers** creates one source-grounded open-knowledge card each week and commits it to `knowledge-base/generated.json`. The feed engine includes these cards in their categories.
- **Firebase Authentication + Cloud Firestore** provides email/password and Google login and private, cross-device bookmarks. The Firebase Spark plan is sufficient; scheduled processing does not use Firebase Cloud Functions.

The archive stores permitted feed metadata, short source previews, attribution and source URLs—not full publisher articles. It can only preserve items the live feed returns while an archive run is happening. Keep the repository within your publishers' terms and remove any source that does not allow the intended metadata use.

## 1. Configure Firebase login and bookmark sync

1. Create a Firebase project at [Firebase Console](https://console.firebase.google.com/) and stay on the **Spark** plan. Curio does not need a service account, Admin SDK, or Cloud Functions.
2. In **Build → Authentication → Get started**, enable **Email/Password** and **Google** sign-in.
3. In **Authentication → Settings → Authorized domains**, add the production hostname and any local development hostname you use.
4. In **Build → Firestore Database**, create a database in production mode.
5. In **Firestore → Rules**, publish the rules from [`firebase/firestore.rules`](../firebase/firestore.rules). They allow an authenticated user to read and write only their own bookmark documents. Rules deployment is separate from application deployment; publish the rules in the Firebase Console or with the Firebase CLI.
6. In **Project settings → General → Your apps**, register a Web app and copy its `apiKey`, `authDomain`, `projectId`, and `appId` into [`public/js/firebase-config.js`](../public/js/firebase-config.js). Set the exported `supportEmail` in that file to the real address users can contact about their data.

Firebase's browser configuration is public by design; it is not an Admin credential. Never put a service-account key or private server credential in `public/`. Firestore rules, not hiding the Firebase web API key, protect bookmark data. Review [`public/privacy.html`](../public/privacy.html) and update it for the site operator and applicable law before enabling accounts for the public.

Bookmarks continue to work in local storage when Firebase is not configured. After sign-in, Curio merges the device's existing bookmarks with the account's bookmarks and syncs device-only entries. The saved-items view remains available when signed out.

## 2. Turn on periodic report archiving

1. Deploy the site and API so `https://YOUR-SITE.example/api/feed` can return the For You feed.
2. In the GitHub repository, open **Settings → Secrets and variables → Actions → Variables** and add:
   - `CURIO_FEED_URL`: the absolute public feed endpoint, including `/api/feed`.
3. Generate a long random token (for example with `openssl rand -hex 32`). Add it as `CURIO_ARCHIVE_TOKEN` in both the hosting provider's server-only environment settings and **Settings → Secrets and variables → Actions → Secrets**. Never add it to frontend config or repository variables. Redeploy after setting it.
4. In **Settings → Actions → General → Workflow permissions**, allow workflows to read and write repository contents.
5. Make sure Actions are enabled and the `main` branch allows the workflow bot to push commits. The scheduled job runs every six hours; use **Actions → Archive source reports → Run workflow** to test it.
6. Confirm the workflow commits new entries to `data/report-archive.json`. Verify the hosting integration deploys bot commits; if not, configure its deploy hook or manually redeploy so the serverless feed reads the updated archive.

The collector requests one live-only snapshot from the feed API, validates source URLs, records attribution and publication metadata, and caps the archive at 5,000 distinct records. Empty or failed snapshots leave the existing archive untouched. It never saves article full text and uses no external Node packages.

The API deployment must package `data/` and `knowledge-base/` alongside the feed engine. Netlify's `included_files` is already configured in `netlify.toml`; Vercel includes imported JSON data with the function bundle.

## 3. Enable weekly open-model knowledge cards

Curio uses the OpenAI-compatible Hugging Face Inference Providers API with the Apache-2.0 Qwen2.5 7B instruct model by default. The workflow supplies only a Wikipedia extract to the model, asks for a strict learning-card format, preserves the source link and attribution, and adds one new card per weekly run.

1. Create a Hugging Face account and a user access token with permission to make **Inference Providers** calls.
2. In the GitHub repository, add `HF_TOKEN` under **Settings → Secrets and variables → Actions → Secrets**. Keep it as a GitHub secret; do not put it in frontend files, repository variables, or commits.
3. Optionally add the repository variable `HF_MODEL` to select another model available through your account's Inference Providers.
4. Run **Actions → Generate open-knowledge cards → Run workflow** to test generation. A successful run commits a new card to `knowledge-base/generated.json`; later feed requests include it automatically.

The model is open-weight, but hosted inference capacity is operated by Hugging Face and its inference partners. Free credits, eligible models, rate limits, and provider availability can change; the weekly workflow uses one inference request and will report provider errors rather than silently saving an empty or fabricated card. AI summaries should still be reviewed before commercial use.

## 4. Local checks and operations

Run `npm run check` before deployment. For archival collection, provide the live endpoint:

```sh
CURIO_FEED_URL=https://YOUR-SITE.example/api/feed \
CURIO_ARCHIVE_TOKEN=YOUR_SERVER_ONLY_ARCHIVE_TOKEN \
node scripts/archive-reports.mjs
```

Knowledge generation is intentionally run in GitHub Actions so `HF_TOKEN` stays off the web server and out of the browser. After setting up the repository variable and secret, use the workflow's manual dispatch for the first card. Enable Firebase's password reset email template in **Authentication → Templates** so the account dialog can send reset links.

If GitHub Actions commits fail, check the workflow's write permission and branch protection. If Firebase login fails, check the Firebase web-app config, enabled providers, authorized domains, and published Firestore rules. If model generation fails, check the `HF_TOKEN` secret, model/provider availability, and free-tier quota in Hugging Face.
