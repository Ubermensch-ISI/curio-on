# Backend setup (quick)

Do these three setups; the code and scheduled jobs are already in the repository.

## 1. Firebase sign-in and bookmarks

1. Create a Firebase project on the free Spark plan. Enable **Authentication → Email/Password** and **Google**.
2. Create Firestore and publish [`firebase/firestore.rules`](../firebase/firestore.rules).
3. Register a Web app. Paste `apiKey`, `authDomain`, `projectId`, and `appId` into [`public/js/firebase-config.js`](../public/js/firebase-config.js); set `supportEmail` too.
4. Add your deployed site under **Authentication → Settings → Authorized domains**. Redeploy.

No Firebase server key is needed. The web config is public; Firestore rules keep bookmarks private to each signed-in user. Review [`public/privacy.html`](../public/privacy.html) before enabling real users.

## 2. Archive older reports

1. In hosting environment settings, add server-only `CURIO_ARCHIVE_TOKEN` with a long random value (generate one with `openssl rand -hex 32`).
2. In GitHub **Settings → Secrets and variables → Actions**, add secret `CURIO_ARCHIVE_TOKEN` with the same value and variable `CURIO_FEED_URL` set to `https://YOUR-SITE/api/feed`.
3. Allow GitHub Actions to write repository contents, then run **Actions → Archive source reports → Run workflow**.

It saves report metadata, attribution and links—not full articles. It runs every six hours and retains up to 5,000 records. Ensure the hosting provider deploys when these archive commits land on `main`.

## 3. Generate learning cards with AI

1. In Google AI Studio, create an API key for a project **without billing enabled** and check which Gemini Flash-Lite model IDs are available to that project.
2. In GitHub **Settings → Secrets and variables → Actions**, add the secret `GEMINI_API_KEY`. Optionally add the variable `GEMINI_MODEL` with the exact model ID shown in AI Studio; the default is `gemini-2.5-flash-lite`.
3. Allow GitHub Actions to write repository contents. **Generate daily learning reels** runs at 8 PM India time and keeps creating source-linked cards from varied Wikipedia topics until 11 PM or Gemini returns a quota/rate-limit response. It saves the finished reels to the knowledge base and the feed. A quota response pauses that day; the next scheduled run is the next day. You can also start it manually from **Actions**, but it only generates during the 8–11 PM window.

The reel template is [`knowledge-base/reel-template.json`](../knowledge-base/reel-template.json); it supplies the title, hook, summary, three takeaways and time/topic label shown by the existing reel design. Gemini free quotas and available model IDs can change. Keeping billing disabled prevents paid usage; the workflow treats a quota/rate-limit response as a stop signal.

**Check:** run `npm run check`. More details: `README.md`; use a real support email and review privacy/licensing before public launch.
