import { createClient } from '@supabase/supabase-js';
import { generateDrafts } from '../lib/draft-generator.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) {
      return res.status(401).json({ error: 'Missing Authorization token' });
    }

    const supabase = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_ANON_KEY,
      { auth: { persistSession: false } }
    );

    const { data: { user }, error: userError } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    if (!adminEmail || (user.email || '').trim().toLowerCase() !== adminEmail) {
      return res.status(403).json({ error: 'Only the VSSR Tech admin can generate AI drafts' });
    }

    const count = Math.min(Math.max(Number(req.body?.count) || 1, 1), 5);
    const created = await generateDrafts({ maxDrafts: count });

    return res.status(200).json({ created, count: created.length });
  } catch (err) {
    console.error('generate-draft error:', err);
    return res.status(500).json({ error: err.message || 'Failed to generate AI draft' });
  }
}
