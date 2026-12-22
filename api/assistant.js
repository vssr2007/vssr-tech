import { createClient } from '@supabase/supabase-js';

function stripHtml(html = '') {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchUrlContext(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'VSSR-Tech-Assistant/1.0' }
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripHtml(titleMatch[1]).slice(0, 180) : '';
    const text = stripHtml(html).slice(0, 4000);
    return { url, title, text };
  } catch {
    return null;
  }
}

// Real live web search via Tavily Search API (free tier)
async function searchWithTavily(query, tavilyKey, maxItems = 8) {
  try {
    const cleanQuery = query
      .replace(/\b(create|generate|generates|give me|tell me|write|make|separate|draft|drafts|post|posts|about|on|the|a|an|please|very)\b/gi, ' ')
      .replace(/\b[1-9]\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'latest AI developments tech news';

    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: tavilyKey,
        query: cleanQuery,
        topic: 'news',
        days: 3,
        search_depth: 'basic',
        max_results: maxItems
      })
    });

    if (!res.ok) return [];
    const data = await res.json();
    return (data.results || []).map((r) => ({
      title: String(r.title || '').trim(),
      source: (() => {
        try { return new URL(r.url).hostname.replace('www.', ''); } catch { return 'Web'; }
      })(),
      pubDate: r.published_date || new Date().toISOString().slice(0, 10),
      snippet: String(r.content || '').slice(0, 600),
      link: String(r.url || '').trim()
    })).filter((r) => r.title && r.link);
  } catch {
    return [];
  }
}

// Fallback RSS search if TAVILY_API_KEY is missing or temporarily unavailable
async function searchFallbackRss(maxItems = 10) {
  const feeds = [
    { name: 'TechCrunch AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
    { name: 'The Verge AI', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
    { name: 'The Hacker News', url: 'https://thehackernews.com/feeds/posts/default?alt=rss' },
    { name: 'MIT Tech Review', url: 'https://www.technologyreview.com/feed/' }
  ];

  const results = await Promise.allSettled(
    feeds.map(async (f) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(f.url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return [];
      const xml = await res.text();
      const list = [];
      for (const m of xml.matchAll(/<(item|entry)>([\s\S]*?)<\/\1>/gi)) {
        if (list.length >= 3) break;
        const b = m[2];
        const title = stripHtml((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
        const link = stripHtml(
          (b.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] ||
          (b.match(/<link[^>]+href=["']([^"']+)["']/i) || [])[1] || ''
        );
        const pubDate = stripHtml((b.match(/<(pubDate|updated|published)>([\s\S]*?)<\/\1>/i) || [])[2] || '');
        if (title && link) list.push({ title, source: f.name, pubDate, snippet: '', link });
      }
      return list;
    })
  );

  return results
    .filter((r) => r.status === 'fulfilled')
    .flatMap((r) => r.value)
    .slice(0, maxItems);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Missing Authorization token' });

    const supabaseUrl = process.env.SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const geminiKey = process.env.GEMINI_API_KEY;
    const tavilyKey = process.env.TAVILY_API_KEY || '';

    if (!supabaseUrl || !anonKey || !serviceKey || !geminiKey) {
      return res.status(500).json({ error: 'Missing required environment variables' });
    }

    const authClient = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } });
    const { data: { user }, error: userErr } = await authClient.auth.getUser(token);
    if (userErr || !user) return res.status(401).json({ error: 'Invalid or expired session' });
    if (!adminEmail || (user.email || '').trim().toLowerCase() !== adminEmail) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const message = String(req.body?.message || '').trim();
    if (!message) return res.status(400).json({ error: 'Message is required' });

    const adminDb = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const { data: existingPosts } = await adminDb
      .from('posts')
      .select('id, title, category, status, publish_date')
      .order('created_at', { ascending: false })
      .limit(30);

    const urlMatch = message.match(/https?:\/\/[^\s<>")]+/i);
    const isManageOnly =
      /\b(list|show|delete|remove|publish|approve|unpublish)\b/i.test(message) &&
      !urlMatch &&
      !/\b(draft|create|write|latest|news|update|search|find)/i.test(message);

    const fetchedPage = urlMatch ? await fetchUrlContext(urlMatch[0]) : null;
    let liveNews = [];
    if (!fetchedPage && !isManageOnly) {
      liveNews = tavilyKey ? await searchWithTavily(message, tavilyKey, 8) : [];
      if (liveNews.length === 0) liveNews = await searchFallbackRss(10);
    }

    const postListText = (existingPosts || [])
      .map((p) => `- id=${p.id} | status=${p.status} | category=${p.category} | title="${p.title}"`)
      .join('\n') || '(no posts yet)';

    const sourceBlock = fetchedPage
      ? `\nFetched Webpage:\nURL: ${fetchedPage.url}\nTitle: ${fetchedPage.title}\nExcerpt: ${fetchedPage.text}\n`
      : liveNews.length
        ? `\nLIVE WEB SEARCH RESULTS (use these exact real stories, facts, dates, and URLs!):\n` +
          liveNews.map((n, i) => `${i + 1}. "${n.title}" — ${n.source} (${n.pubDate})\n   URL: ${n.link}${n.snippet ? `\n   Snippet: ${n.snippet}` : ''}`).join('\n') + `\n`
        : '';

    const prompt = `You are the sharp, factual AI Post Assistant for "VSSR Tech" (daily Tech, Research & AI briefings).
Only the Admin owner can talk to you. You CAN create 1 to 5 separate drafts at once using the "posts" array!

Existing Posts:
${postListText}
${sourceBlock}
Admin Request: "${message}"

Rules:
- NEVER write vague filler titles. Always name the real company, model, paper, or event from the LIVE WEB SEARCH RESULTS or Fetched Webpage above.
- If the admin asks to create multiple drafts (e.g. "5 separate drafts"), return up to 5 separate objects inside the "posts" array using DISTINCT stories from above, with action "create_drafts".
- If the admin asks to publish immediately, use action "create_published".
- If the admin asks a question ("tell me latest updates", "list drafts"), use action "reply" and summarize the real stories clearly as numbered bullets (exact names, facts, dates, sources).
- If they ask to publish/unpublish/delete an existing post, match its exact uuid in "target_post_id".
- Do NOT invent statistics, quotes, or URLs not present above.

Return strictly valid JSON:
{
  "action": "create_drafts" | "create_published" | "publish_post" | "unpublish_post" | "delete_post" | "reply",
  "reply": "Clear, specific answer or confirmation (numbered list of real stories)",
  "target_post_id": "exact uuid if modifying/deleting one existing post, else null",
  "posts": [
    {
      "title": "Specific factual headline under 85 chars",
      "category": "AI" | "Research" | "Tech News",
      "read_time": "2 min read" | "3 min read" | "4 min read",
      "tldr": "Crisp 2-sentence plain-English summary with concrete facts",
      "body": "3 short paragraphs separated by \\n\\n",
      "source_name": "Exact source name",
      "source_url": "Exact URL from above"
    }
  ]
}`;

    const models = ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'];
    let gemRes = null;
    for (let i = 0; i < models.length; i++) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${models[i]}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      gemRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
        })
      });
      if (gemRes.ok || (gemRes.status !== 503 && gemRes.status !== 429)) break;
      await new Promise((r) => setTimeout(r, 1500));
    }

    if (!gemRes.ok) {
      const t = await gemRes.text();
      throw new Error(`Gemini API error (${gemRes.status}): ${t.slice(0, 180)}`);
    }

    const gemData = await gemRes.json();
    const raw = gemData?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!raw) throw new Error('Gemini returned an empty response');
    const plan = JSON.parse(raw);

    const allowedCats = ['AI', 'Research', 'Tech News'];
    let affectedPosts = [];

    if ((plan.action === 'create_drafts' || plan.action === 'create_draft' || plan.action === 'create_published') && Array.isArray(plan.posts) && plan.posts.length > 0) {
      const status = plan.action === 'create_published' ? 'published' : 'draft';
      const rows = plan.posts.slice(0, 5).map((p) => ({
        title: String(p.title || 'New Tech Update').trim(),
        category: allowedCats.includes(p.category) ? p.category : 'AI',
        status,
        ai_generated: true,
        publish_date: new Date().toISOString().slice(0, 10),
        read_time: String(p.read_time || '3 min read').trim(),
        tldr: String(p.tldr || 'Summary drafted by VSSR Tech Assistant.').trim(),
        body: String(p.body || message).trim(),
        source_name: String(p.source_name || '').trim(),
        source_url: String(p.source_url || '').trim(),
        comments_enabled: true
      }));
      const { data, error } = await adminDb.from('posts').insert(rows).select('*');
      if (error) throw new Error(error.message);
      affectedPosts = data || [];
    } else if (plan.action === 'publish_post' && plan.target_post_id) {
      const { data, error } = await adminDb
        .from('posts')
        .update({ status: 'published', publish_date: new Date().toISOString().slice(0, 10) })
        .eq('id', plan.target_post_id)
        .select('*');
      if (error) throw new Error(error.message);
      affectedPosts = data || [];
    } else if (plan.action === 'unpublish_post' && plan.target_post_id) {
      const { data, error } = await adminDb
        .from('posts')
        .update({ status: 'draft' })
        .eq('id', plan.target_post_id)
        .select('*');
      if (error) throw new Error(error.message);
      affectedPosts = data || [];
    } else if (plan.action === 'delete_post' && plan.target_post_id) {
      const { error } = await adminDb.from('posts').delete().eq('id', plan.target_post_id);
      if (error) throw new Error(error.message);
    }

    return res.status(200).json({
      action: plan.action || 'reply',
      reply: String(plan.reply || 'Done!'),
      count: affectedPosts.length,
      posts: affectedPosts
    });
  } catch (err) {
    console.error('assistant error:', err);
    return res.status(500).json({ error: err.message || 'Assistant failed' });
  }
}
