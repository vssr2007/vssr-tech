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

async function searchLiveNews(query, maxItems = 7) {
  const feeds = [
    'https://techcrunch.com/category/artificial-intelligence/feed/',
    'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml',
    'https://thehackernews.com/feeds/posts/default?alt=rss',
    'https://news.google.com/rss/search?q=' +
      encodeURIComponent(
        (query.toLowerCase().includes('ai')
          ? 'OpenAI OR Anthropic OR Google AI OR Gemini OR LLM'
          : query.replace(/[^a-zA-Z0-9\s]/g, ' ').trim()) + ' when:3d'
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
        const source = stripHtml(
          (b.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] ||
          new URL(url).hostname.replace('www.', '')
        );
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
      !/\b(draft|create|write|latest|news|update)/i.test(message);

    const fetchedPage = urlMatch ? await fetchUrlContext(urlMatch[0]) : null;
    const liveNews = (!fetchedPage && !isManageOnly) ? await searchLiveNews(message, 7) : [];

    const postListText = (existingPosts || [])
      .map((p) => `- id=${p.id} | status=${p.status} | category=${p.category} | title="${p.title}"`)
      .join('\n') || '(no posts yet)';

    const sourceBlock = fetchedPage
      ? `\nFetched Webpage:\nURL: ${fetchedPage.url}\nTitle: ${fetchedPage.title}\nExcerpt: ${fetchedPage.text}\n`
      : liveNews.length
        ? `\nLIVE NEWS FROM THE PAST FEW DAYS (use these exact real stories, names, and sources!):\n` +
          liveNews.map((n, i) => `${i + 1}. "${n.title}" — ${n.source} (${n.pubDate})\n   URL: ${n.link}`).join('\n') + `\n`
        : '';

    const prompt = `You are the sharp, factual AI Post Assistant for "VSSR Tech" (daily Tech, Research & AI briefings).
Only the Admin owner can talk to you.

Existing Posts:
${postListText}
${sourceBlock}
Admin Request: "${message}"

Rules:
- NEVER write vague filler titles like "The Latest Breakthroughs in AI". Always name the real company, model, paper, or event from the LIVE NEWS or Fetched Webpage above.
- If the admin asks "tell me latest ..." or a question without asking to create a post, choose "reply" and summarize the real live news clearly as numbered bullet points (mentioning exact names/sources/dates).
- If the admin asks to draft/create/write a post from a link or topic, choose "create_draft" (use "create_published" ONLY if they explicitly say publish live right now). Pick the strongest real story from the context and attach its exact source_name and source_url.
- If they ask to publish/approve an existing draft, match its exact id and choose "publish_post".
- If they ask to unpublish/move back to draft, choose "unpublish_post".
- If they ask to delete/remove an existing post, choose "delete_post".
- Do NOT invent stats, quotes, or URLs not present above.

Return strictly valid JSON:
{
  "action": "create_draft" | "create_published" | "publish_post" | "unpublish_post" | "delete_post" | "reply",
  "reply": "Clear, specific answer with bullet points when listing news, or concise confirmation when modifying posts",
  "target_post_id": "exact uuid if modifying/deleting an existing post, else null",
  "post": {
    "title": "Specific, factual headline naming the real company/tech/event (under 85 chars)",
    "category": "AI" | "Research" | "Tech News",
    "read_time": "2 min read" | "3 min read" | "4 min read",
    "tldr": "Crisp 2-sentence plain-English summary with concrete facts",
    "body": "3 short paragraphs separated by \\n\\n covering what happened, the key details, and why it matters.",
    "source_name": "Exact publication name",
    "source_url": "Exact URL from context or empty string"
  }
}`;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const gemRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
      })
    });

    if (!gemRes.ok) {
      const t = await gemRes.text();
      throw new Error(`Gemini API error (${gemRes.status}): ${t.slice(0, 180)}`);
    }

    const gemData = await gemRes.json();
    const raw = gemData?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!raw) throw new Error('Gemini returned an empty response');
    const plan = JSON.parse(raw);

    const allowedCats = ['AI', 'Research', 'Tech News'];
    let affectedPost = null;

    if (plan.action === 'create_draft' || plan.action === 'create_published') {
      const p = plan.post || {};
      const status = plan.action === 'create_published' ? 'published' : 'draft';
      const insertPayload = {
        title: String(p.title || fetchedPage?.title || liveNews[0]?.title || 'New Tech Update').trim(),
        category: allowedCats.includes(p.category) ? p.category : 'AI',
        status,
        ai_generated: true,
        publish_date: new Date().toISOString().slice(0, 10),
        read_time: String(p.read_time || '3 min read').trim(),
        tldr: String(p.tldr || '').trim() || 'Summary drafted by VSSR Tech Assistant.',
        body: String(p.body || '').trim() || (fetchedPage?.text?.slice(0, 800) || message),
        source_name: String(p.source_name || liveNews[0]?.source || '').trim(),
        source_url: String(p.source_url || fetchedPage?.url || liveNews[0]?.link || '').trim(),
        comments_enabled: true
      };
      const { data, error } = await adminDb.from('posts').insert(insertPayload).select('*').single();
      if (error) throw new Error(error.message);
      affectedPost = data;
    } else if (plan.action === 'publish_post' && plan.target_post_id) {
      const { data, error } = await adminDb
        .from('posts')
        .update({ status: 'published', publish_date: new Date().toISOString().slice(0, 10) })
        .eq('id', plan.target_post_id)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      affectedPost = data;
    } else if (plan.action === 'unpublish_post' && plan.target_post_id) {
      const { data, error } = await adminDb
        .from('posts')
        .update({ status: 'draft' })
        .eq('id', plan.target_post_id)
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      affectedPost = data;
    } else if (plan.action === 'delete_post' && plan.target_post_id) {
      const { error } = await adminDb.from('posts').delete().eq('id', plan.target_post_id);
      if (error) throw new Error(error.message);
    }

    return res.status(200).json({
      action: plan.action || 'reply',
      reply: String(plan.reply || 'Done!'),
      post: affectedPost
    });
  } catch (err) {
    console.error('assistant error:', err);
    return res.status(500).json({ error: err.message || 'Assistant failed' });
  }
}
