# Curio Knowledge Base

This folder is the editorial seed library. It is deliberately separate from the frontend and server code.

## Add a history reel

Edit `history.json` and add an object to `items`:

```json
{
  "id": "unique-kebab-case-id",
  "title": "Readable title",
  "wikipediaTitle": "Exact Wikipedia page title",
  "period": "Era · Region",
  "hook": "A one-line curiosity prompt. Keep it factual.",
  "fallbackGist": "A short human-written gist used if Wikipedia or AI is unavailable.",
  "accent": "coral",
  "emoji": "🏺"
}
```

The backend fetches the current article using Wikimedia's REST API, extracts readable text, and (when configured) asks the AI provider to return the reel fields. The seed gist and hook are fallbacks, not substitutes for source attribution.

## Scheduled source-grounded cards

`generated.json` is maintained by the `Generate daily learning reels` GitHub Actions workflow. Each run selects new Wikipedia pages from rotating topics, sends only each extract to Gemini, and stores the source link, revision, licence note and formatted card fields. Generation is scheduled daily and can start at any time; it stops when no new pages remain or Gemini reports a quota/rate limit. `generation-state.json` records that daily pause so reruns do not keep calling after the limit is reached.

Edit `reel-template.json` to adjust the generated fields. The placeholders map to the existing reel component (`title`, `hook`, `gist`, three `takeaways`, and `period`). Review generated cards for accuracy before commercial reuse. Do not add API tokens to these JSON files.

## Add other subjects

Add another JSON file (for example `science.json`) and extend the `KNOWLEDGE_BASES` map in `server/feed-engine.mjs`. Keep one subject per file. Do not put API keys or private data here.

## Attribution

Wikipedia content is available under Creative Commons Attribution-ShareAlike (CC BY-SA) unless otherwise specified. The app includes a source link and licence attribution with each Wikipedia-derived reel. Review the source article's own metadata before republishing content from another wiki.
