// Import existing website pages into Sanity as pageOverride documents.
//
//   Preview (changes nothing):  npx tsx scripts/import-pages-to-cms.ts
//   Import for real:            npx tsx scripts/import-pages-to-cms.ts --write
//
// The write token is read from SANITY_WRITE_TOKEN.
// Safe to run more than once: existing documents in Sanity are not overwritten.

import { createClient } from "@sanity/client";
import { randomBytes } from "node:crypto";
import { allPages } from "../lib/pages";

const write = process.argv.includes("--write");
const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID ?? "ug7zt6ge";
const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET ?? "production";
const token = process.env.SANITY_WRITE_TOKEN;

if (write && !token) {
  console.error("Error: Please set the SANITY_WRITE_TOKEN environment variable before running with --write.");
  process.exit(1);
}

const client = createClient({
  projectId,
  dataset,
  apiVersion: "2025-01-01",
  token,
  useCdn: false,
});

const key = () => randomBytes(6).toString("hex");

async function main() {
  const pages = allPages();
  console.log(`Found ${pages.length} pages in the website codebase.`);

  const existingDocs = write
    ? await client.fetch<Array<{ _id: string; path?: string }>>('*[_type == "pageOverride"]{_id, path}')
    : [];
  const existingPaths = new Set(existingDocs.map((d) => d.path).filter(Boolean));

  let created = 0;
  let skipped = 0;

  for (const page of pages) {
    const slug = page.path.replace(/\//g, "-").replace(/^-|-$/g, "");
    const docId = `page-override-${slug}`;

    if (existingPaths.has(page.path)) {
      console.log(`skip     ${page.path} (already in Sanity)`);
      skipped++;
      continue;
    }

    const hero = page.blocks.find((b) => b.type === "hero") as { title?: string; text?: string } | undefined;
    const faqBlock = page.blocks.find((b) => b.type === "faq") as { items?: Array<{ q: string; a: string }> } | undefined;

    const doc: { _id: string; _type: string; [key: string]: unknown } = {
      _id: docId,
      _type: "pageOverride",
      title: page.meta.title || page.path,
      path: page.path,
    };

    if (hero?.title) doc.heroTitle = hero.title;
    if (hero?.text) doc.heroText = hero.text;

    if (page.meta.title || page.meta.description) {
      doc.seo = {
        _type: "seo",
        metaTitle: page.meta.title,
        description: page.meta.description,
      };
    }

    if (faqBlock?.items && faqBlock.items.length > 0) {
      doc.faqs = faqBlock.items.map((item) => ({
        _type: "faq",
        _key: key(),
        q: item.q,
        a: item.a,
      }));
    }

    if (!write) {
      console.log(`would add: [${doc.title}] (${page.path})`);
      created++;
    } else {
      await client.createIfNotExists(doc);
      console.log(`added:    [${doc.title}] (${page.path})`);
      created++;
    }
  }

  console.log(`\n${write ? "Done" : "Preview only (nothing changed)"}: ${created} ${write ? "added" : "to add"}, ${skipped} skipped.`);
  if (!write) {
    console.log("To import into Sanity, run:\n  $env:SANITY_WRITE_TOKEN=\"your_token\"; npx tsx scripts/import-pages-to-cms.ts --write");
  }
}

main().catch(console.error);
