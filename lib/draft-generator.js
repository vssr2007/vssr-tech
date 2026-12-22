import Parser from 'rss-parser';
import { createClient } from '@supabase/supabase-js';

const parser = new Parser({ timeout: 5000 });

const FEEDS = [
  { name: 'arXiv AI', category: 'Research', url: 'https://export.arxiv.org/rss/cs.AI' },
  { name: 'TechCrunch AI', category: 'AI', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { name: 'MIT Technology Review', category: 'Tech News', url: 'https://www.technologyreview.com/feed/' },
  { name: 'Hacker News', category: 'Tech News', url: 'https://hnrss.org/frontpage?count=10' },
  { name: 'Hugging Face Blog', category: 'AI', url: 'https://huggingface.co/blog/feed.xml' }
];

function stripHtml(text = '') {
  return text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function fetchCandidateItems(existingUrls, limit = 10) {
  const results = await Promise.allSettled(
    FEEDS.map(async (feed) => {
      const parsed = await parser.parseURL(feed.url);
      return (parsed.items || [])
        .slice(0, 4)
        .map((item) => ({
          title: stripHtml(item.title || '').slice(0, 180),
          snippet: stripHtml(item.contentSnippet || item.content || item.summary || '').slice(0, 700),
          sourceName: feed.name,
          sourceUrl: (item.link || '').trim(),
          suggestedCategory: feed.category
        }))
        .filter((x) => x.sourceUrl && !existingUrls.has(x.sourceUrl));
    })
  );

  // Interleave items across feeds for variety
  const lists = results
    .filter((r) => r.status === 'fulfilled' && r.value.length > 0)
    .map((r) => r.value);

  const candidates = [];
  let idx = 0;
  while (candidates.length < limit) {
    let added = false;
    for (const list of lists) {
      if (idx < list.length && candidates.length < limit) {
        candidates.push(list[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx++;
  }
  return candidates;
}

async function draftWithGemini(item, apiKey) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = `You are the editor of "VSSR Tech", a friendly daily briefing for tech news, research papers, and major AI developments.
Using ONLY the source info below (do NOT invent facts or stats), write a clear, engaging post draft.

Source Title: ${item.title}
Source Name: ${item.sourceName}
Suggested Category: ${item.suggestedCategory}
Source URL: ${item.sourceUrl}
Snippet: ${item.snippet}

Return strictly valid JSON:
{
  "title": "Clean headline under 85 chars",
  "category": "AI" or "Research" or "Tech News",
  "read_time": "2 min read" or "3 min read" or "4 min read",
  "tldr": "Crisp 2-sentence plain-English summary",
  "body": "3 short paragraphs separated by double newlines (\\n\\n)."
}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.4, responseMimeType: 'application/json' }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini error (${res.status}): ${errText.slice(0, 150)}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Empty Gemini response');
  const parsed = JSON.parse(rawText);
  const allowedCats = ['AI', 'Research', 'Tech News'];

  return {
    title: String(parsed.title || item.title).trim(),
    category: allowedCats.includes(parsed.category) ? parsed.category : item.suggestedCategory,
    status: 'draft',
    ai_generated: true,
    publish_date: new Date().toISOString().slice(0, 10),
    read_time: String(parsed.read_time || '3 min read').trim(),
    tldr: String(parsed.tldr || item.snippet.slice(0, 200)).trim(),
    body: String(parsed.body || item.snippet).trim(),
    source_name: item.sourceName,
    source_url: item.sourceUrl,
    comments_enabled: true
  };
}

export async function generateDrafts({ maxDrafts = 5 } = {}) {
  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false } }
  );
  const geminiKey = process.env.GEMINI_API_KEY;

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || !geminiKey) {
    throw new Error('Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or GEMINI_API_KEY');
  }

  const { data: existingRows } = await supabase
    .from('posts')
    .select('source_url')
    .not('source_url', 'is', null)
    .limit(500);

  const existingUrls = new Set((existingRows || []).map((r) => (r.source_url || '').trim()));
  const candidates = await fetchCandidateItems(existingUrls, maxDrafts * 2);

  // Draft in parallel so multiple drafts finish quickly
  const batch = candidates.slice(0, maxDrafts);
  const draftResults = await Promise.allSettled(
    batch.map((item) => draftWithGemini(item, geminiKey))
  );

  const toInsert = draftResults
    .filter((r) => r.status === 'fulfilled')
    .map((r) => r.value);

  if (toInsert.length === 0) return [];

  const { data: inserted, error } = await supabase
    .from('posts')
    .insert(toInsert)
    .select('*');

  if (error) {
    console.error('Supabase insert error:', error.message);
    return [];
  }
  return inserted || [];
}
