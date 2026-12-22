async function searchLiveNews(query, maxItems = 7) {
  const feeds = [
    'https://techcrunch.com/category/artificial-intelligence/feed/',
    'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml',
    'https://thehackernews.com/feeds/posts/default?alt=rss',
    'https://news.google.com/rss/search?q=' +
      encodeURIComponent(
        (query.toLowerCase().includes('ai') ? 'OpenAI OR Anthropic OR Google AI OR Gemini OR LLM' : query.replace(/[^a-zA-Z0-9\s]/g, ' ').trim()) +
        ' when:3d'
      ) +
      '&hl=en-US&gl=US&ceid=US:en'
  ];

  const results = await Promise.allSettled(
    feeds.map(async (url) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return [];
      const xml = await res.text();
      const list = [];
      const matches = xml.matchAll(/<(item|entry)>([\s\S]*?)<\/\1>/gi);
      for (const m of matches) {
        if (list.length >= 3) break;
        const b = m[2];
        const title = stripHtml((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
        const link = stripHtml(
          (b.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] ||
          (b.match(/<link[^>]+href=["']([^"']+)["']/i) || [])[1] || ''
        );
        const pubDate = stripHtml((b.match(/<(pubDate|updated|published)>([\s\S]*?)<\/\1>/i) || [])[2] || '');
        const source = stripHtml((b.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || new URL(url).hostname.replace('www.', ''));
        if (title && link) list.push({ title, source, pubDate, link });
      }
      return list;
    })
  );

  return results
    .filter((r) => r.status === 'fulfilled')
    .flatMap((r) => r.value)
    .slice(0, maxItems);
}
