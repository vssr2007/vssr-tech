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
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchUrlContext(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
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

    // Verify caller JWT & Admin email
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

    // If user pasted a link, fetch its content to ground Gemini's draft
    const urlMatch = message.match(/https?:\/\/[^\s<>")]+/i);
    const fetchedPage = urlMatch ? await fetchUrlContext(urlMatch[0]) : null;

    const postListText = (existingPosts || [])
      .map(p => `- id=${p.id} | status=${p.status} | category=${p.category} | title="${p.title}"`)
      .join('\n') || '(no posts yet)';

    const sourceBlock = fetchedPage
      ? `\nFetched Webpage Context:\nURL: ${fetchedPage.url}\nTitle: ${fetchedPage.title}\nExcerpt: ${fetchedPage.text}\n`
      : '';

    const prompt = `You are the built-in AI Post Assistant for "VSSR Tech", a private daily briefing site for tech news, research, and AI.
Only the Admin owner can talk to you. Decide what single action to take based on the Admin's instruction.

Existing Posts:
${postListText}
${sourceBlock}
Admin Request: "${message}"

Rules:
- If the admin asks to draft/summarize/add a post from a link, topic, or text, choose "create_draft" (use "create_published" ONLY if they explicitly say publish/post live immediately).
- If they ask to publish/approve an existing draft, match its exact id and choose "publish_post".
- If they ask to unpublish/move back to draft, choose "unpublish_post".
- If they ask to delete/remove an existing post, choose "delete_post".
- If they just ask a question (like listing drafts or checking status), choose "reply".
- Ground any draft strictly in the fetched webpage context or the admin's message; do not invent statistics or fake URLs.

Return strictly valid JSON:
{
  "action": "create_draft" | "create_published" | "publish_post" | "unpublish_post" | "delete_post" | "reply",
  "reply": "Short friendly confirmation or answer (1-3 sentences)",
  "target_post_id": "exact uuid if modifying/deleting an existing post, else null",
  "post": {
    "title": "Headline under 85 chars",
    "category": "AI" | "Research" | "Tech News",
    "read_time": "2 min read" | "3 min read" | "4 min read",
    "tldr": "Crisp 2-sentence plain-English summary",
    "body": "3 short paragraphs separated by \\n\\n",
    "source_name": "Site or publication name",
    "source_url": "Exact URL from message or empty string"
  }
}`;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const gemRes = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: 'application/json'
        }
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
        title: String(p.title || fetchedPage?.title || 'New Tech Update').trim(),
        category: allowedCats.includes(p.category) ? p.category : 'AI',
        status,
        ai_generated: true,
        publish_date: new Date().toISOString().slice(0, 10),
        read_time: String(p.read_time || '3 min read').trim(),
        tldr: String(p.tldr || '').trim() || 'Summary drafted by VSSR Tech Assistant.',
        body: String(p.body || '').trim() || (fetchedPage?.text?.slice(0, 800) || message),
        source_name: String(p.source_name || '').trim(),
        source_url: String(p.source_url || fetchedPage?.url || '').trim(),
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
