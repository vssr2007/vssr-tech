import { generateDrafts } from '../lib/draft-generator.js';

async function main() {
  console.log('Starting VSSR Tech daily AI draft generation...');
  const created = await generateDrafts({ maxDrafts: 3 });
  console.log(`Done. Created ${created.length} new draft(s):`);
  for (const d of created) {
    console.log(`- [${d.category}] ${d.title}`);
  }
}

main().catch((err) => {
  console.error('Daily draft job failed:', err);
  process.exit(1);
});
