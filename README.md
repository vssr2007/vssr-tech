# VSSR Tech — Free Live Deployment Guide

**VSSR Tech** is a private/shareable daily hub for **Tech News, Research, and AI** with:
- Automatic daily **AI draft templates** (live RSS + arXiv feeds → Google Gemini free tier → Supabase draft queue)
- On-demand **"Generate AI Draft"** button inside your Admin Portal (zero daily Git usage!)
- Exclusive **Admin login** to approve, edit, schedule, unpublish, delete posts, and moderate comments
- Clean **Reader** experience with search, category filters, **Saved** bookmarks, likes, comments, light/dark mode, and WhatsApp sharing
- **100% Free Stack:** Vercel (`vssrtech.vercel.app`) + Supabase + Google Gemini API free tier + GitHub Actions

---

## Step 1: Set Up Supabase (Free Database & Login)
1. Create a free account at **https://supabase.com** and create a new project (e.g., `vssr-tech`).
2. Open **SQL Editor → New Query**, paste the full contents of `supabase/schema.sql`, and click **Run**.
   - **Important:** Replace `'admin@vssrtech.com'` inside `public.admin_users` with the exact email you'll use to log in as Admin.
3. Go to **Authentication → Users → Add User → Create New User** and create your Admin email + strong password (check **Auto Confirm User**).
4. Readers can sign up/sign in with their own email from the site (under **Account & Role → Reader**).
5. Copy these 3 values from **Project Settings → API**:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY` (public key)
   - `SUPABASE_SERVICE_ROLE_KEY` (private key — keep secret!)

---

## Step 2: Get a Free Gemini API Key
1. Go to **https://aistudio.google.com/apikey** and sign in with Google.
2. Click **Create API Key** and copy it (`GEMINI_API_KEY`).

---

## Step 3: Upload Once to GitHub
1. Create a new repository on **https://github.com** named `vssr-tech`.
2. Upload all files in this folder to the repository (you only do this once!).

---

## Step 4: Deploy Free on Vercel
1. Go to **https://vercel.com**, sign in with GitHub, and click **Add New → Project**.
2. Select your `vssr-tech` repo (keep the project name `vssrtech` to get `https://vssrtech.vercel.app` if available).
3. Before clicking **Deploy**, open **Environment Variables** and add:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `ADMIN_EMAIL` (exact email you added in Supabase)
   - `GEMINI_API_KEY`
4. Click **Deploy**! Within a minute your live site is ready to share.

---

## Step 5: Enable Automatic Daily Morning Drafts (Optional, Zero Daily Git)
1. In your GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret**.
2. Add these 3 secrets:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `GEMINI_API_KEY`
3. That's it! GitHub Actions will automatically run `.github/workflows/daily-drafts.yml` every morning at **7:00 AM IST** (`30 1 * * *` UTC) and drop 3 fresh AI-drafted templates into your Admin Portal review queue.
4. You can also click **"Generate AI Draft"** anytime inside your Admin Portal without opening GitHub.

---

## Built-In AI Post Assistant (Admin Portal)
Inside your Admin Portal, open the **AI Assistant** tab to manage posts with plain-English commands (admin-only via `/api/assistant`):
- Paste any article URL to fetch its text and turn it into a grounded draft
- Ask for a draft on a specific tech, research, or AI topic
- Say *"publish [post]"*, *"unpublish [post]"*, or *"delete [post]"* to manage your queue
