import Parser from 'rss-parser';
import { createClient } from '@supabase/supabase-js';

const parser = new Parser({ timeout: 12000 });

// 100% free public RSS feeds for Tech, Research & AI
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

async function fetchCandidateItems(existingUrls, limit = 15) {
  const candidates = [];

  for (const feed of FEEDS) {
    try {
      const parsed = await parser.parseURL(feed.url);
      for (const item of (parsed.items || []).slice(0, 6)) {
        const link = (item.link || '').trim();
        if (!link || existingUrls.has(link)) continue;
        candidates.push({
          title: stripHtml(item.title || '').slice(0, 180),
          snippet: stripHtml(item.contentSnippet || item.content || item.summary || '').slice(0, 700),
          sourceName: feed.name,
          sourceUrl: link,
          suggestedCategory: feed.category,
          pubDate: item.isoDate || item.pubDate || new Date().toISOString()
        });
      }
    } catch (err) {
      console.warn(`Skipping feed ${feed.name}: ${err.message}`);
    }
  }

  return candidates.slice(0, limit);
}

async function draftWithGemini(item, apiKey) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = `You are the editor of "VSSR Tech", a friendly daily briefing for friends and family covering tech news, research papers, and major AI developments.

Using ONLY the source info below (do NOT invent facts, statistics, or quotes not present in the snippet), write a clear, engaging post draft.

Source Title: ${item.title}
Source Name: ${item.sourceName}
Suggested Category: ${item.suggestedCategory}
Source URL: ${item.sourceUrl}
Snippet: ${item.snippet}

Return strictly valid JSON with these exact keys:
{
  "title": "Clean, engaging headline under 85 chars",
  "category": "AI" or "Research" or "Tech News",
  "read_time": "2 min read" or "3 min read" or "4 min read",
  "tldr": "Crisp 2-sentence plain-English summary",
  "body": "3 short paragraphs separated by double newlines (\\n\\n) explaining what happened and why it matters to everyday readers."
}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: 'application/json'
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('Gemini returned empty draft');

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

export async function generateDrafts({ maxDrafts = 3 } = {}) {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;

  if (!supabaseUrl || !serviceKey || !geminiKey) {
    throw new Error('Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or GEMINI_API_KEY');
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false }
  });

  // Load recent source URLs so we never duplicate the same story
  const { data: existingRows } = await supabase
    .from('posts')
    .select('source_url')
    .not('source_url', 'is', null)
    .limit(500);

  const existingUrls = new Set((existingRows || []).map(r => (r.source_url || '').trim()));
  const candidates = await fetchCandidateItems(existingUrls, maxDrafts * 3);

  const created = [];
  for (const item of candidates) {
    if (created.length >= maxDrafts) break;
    try {
      const draft = await draftWithGemini(item, geminiKey);
      const { data: inserted, error } = await supabase
        .from('posts')
        .insert(draft)
        .select('*')
        .single();

      if (!error && inserted) {
        created.push(inserted);
        existingUrls.add(item.sourceUrl);
      }
    } catch (err) {
      console.warn(`Draft failed for "${item.title}": ${err.message}`);
    }
  }

  return created;
}
