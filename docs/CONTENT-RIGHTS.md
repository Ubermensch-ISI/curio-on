# Content, licensing and publishing notes

This is product guidance, not legal advice. A publicly accessible RSS/API endpoint does not automatically grant permission to republish the publisher's articles, images, headlines or summaries commercially.

## Curio's default handling

1. Keep publisher-owned article text on the publisher's website.
2. Use only RSS metadata and the description/summary supplied by the feed, and keep previews brief.
3. Attribute the publisher by name and link every story to its original URL.
4. Do not scrape publisher article pages, defeat paywalls, download restricted images, or copy full articles into the Curio knowledge base.
5. If a publisher's terms do not allow your intended display, monetisation or commercial use, disable its feed or obtain permission.
6. Treat images in third-party feeds as publisher-owned unless the feed clearly identifies a reusable licence. Do not assume that an image is free because its URL appears in RSS.

## Source types

### Wikipedia / Wikimedia

The backend retrieves article HTML through the Wikimedia REST API and displays a short original summary rather than a reproduction of the article. Wikipedia text is generally available under Creative Commons Attribution-ShareAlike (CC BY-SA), subject to the licence and attribution information on each page. Keep the source link visible; the reel's Read more sheet shows page licence metadata when returned. If you redistribute adapted Wikipedia text, comply with the applicable CC BY-SA terms and provide attribution and licence information. Wikipedia logos, trademarks and some media may have different rules.

### RSS publishers

An RSS feed is a discovery mechanism, not a blanket commercial syndication licence. The current sample configuration includes JSTOR Daily, BBC, The Indian Express and NASA feeds. Their terms differ; the configuration includes a reminder per source. Before publishing, review each publisher's live terms and remove or disable any feed that does not permit your intended use. In particular, do not assume a BBC feed is cleared for a commercial website.

### GDELT

GDELT DOC 2.0 supplies article-discovery metadata (headline, URL, image metadata and other fields) from monitored news sources. Curio uses it for headline-only previews and sends readers to the original publisher. Cite the GDELT Project in your product's source/methodology page and keep publisher article pages subject to their own rights.

## AI summaries

AI output is not proof of accuracy or permission to reuse source material. The prompt instructs the model to summarise only supplied source text, but editorial review is still needed for a public product. Keep summaries short, attribute their sources, and do not use AI to create a substitute for a paid article. Headline-only GDELT items are intentionally not sent to AI.
