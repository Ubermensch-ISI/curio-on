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

1. Create a Hugging Face token that can call **Inference Providers**.
2. Add it as the GitHub Actions secret `HF_TOKEN`.
3. Run **Actions → Generate open-knowledge cards → Run workflow**. One source-linked Wikipedia learning card is generated weekly and included in feeds.

The default open model uses Hugging Face's hosted free allowance when available. Free quota and model availability can change; no AI token is required for the rest of the app.

**Check:** run `npm run check`. More details: `README.md`; use a real support email and review privacy/licensing before public launch.
