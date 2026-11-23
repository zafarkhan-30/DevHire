// One-time import of the existing blog posts, articles and e-books into Sanity.
//
//   Preview (changes nothing):  node scripts/import-to-cms.mjs
//   Import for real:            node scripts/import-to-cms.mjs --write
//
// The token is read from the SANITY_WRITE_TOKEN environment variable (never put it in a file in the repo).
// Safe to run more than once: documents already in Sanity are left alone, so edits made in the Studio are never overwritten.
import { createClient } from "@sanity/client";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const write = process.argv.includes("--write");
const projectId = process.env.NEXT_PUBLIC_SANITY_PROJECT_ID ?? "ug7zt6ge";
const dataset = process.env.NEXT_PUBLIC_SANITY_DATASET ?? "production";

if (write && !process.env.SANITY_WRITE_TOKEN) {
  console.error("Set SANITY_WRITE_TOKEN first (see the steps in the chat). Nothing was imported.");
  process.exit(1);
}

const client = createClient({ projectId, dataset, apiVersion: "2025-01-01", token: process.env.SANITY_WRITE_TOKEN, useCdn: false });

const key = () => randomBytes(6).toString("hex");

// --- Markdown body -> Portable Text -------------------------------------------------------------

// Turns **bold**, *italic*, [text](url) and `code` into spans with marks.
function inline(text) {
  const markDefs = [];
  const children = [];
  const pattern = /\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`/g;
  let last = 0;
  const push = (value, marks = []) => value && children.push({ _type: "span", _key: key(), text: value, marks });
  for (const match of text.matchAll(pattern)) {
    push(text.slice(last, match.index));
    if (match[1] !== undefined) push(match[1], ["strong"]);
    else if (match[2] !== undefined) push(match[2], ["em"]);
    else if (match[3] !== undefined) {
      const markKey = key();
      markDefs.push({ _type: "link", _key: markKey, href: match[4] });
      push(match[3], [markKey]);
    } else push(match[5]);
    last = match.index + match[0].length;
  }
  push(text.slice(last));
  if (!children.length) push("");
  return { children, markDefs };
}

const block = (text, style = "normal", list) => ({ _type: "block", _key: key(), style, ...(list ? { listItem: list, level: 1 } : {}), ...inline(text) });

function toPortableText(markdown) {
  const out = [];
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) out.push(block(paragraph.join(" ")));
    paragraph = [];
  };
  for (const raw of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    let m;
    if (!line) flush();
    else if ((m = line.match(/^(#{2,3})\s+(.*)$/))) (flush(), out.push(block(m[2], m[1].length === 2 ? "h2" : "h3")));
    else if ((m = line.match(/^>\s?(.*)$/))) (flush(), out.push(block(m[1], "blockquote")));
    else if ((m = line.match(/^[-*]\s+(.*)$/))) (flush(), out.push(block(m[1], "normal", "bullet")));
    else if ((m = line.match(/^\d+\.\s+(.*)$/))) (flush(), out.push(block(m[1], "normal", "number")));
    else paragraph.push(line);
  }
  flush();
  return out;
}

// --- Assets -------------------------------------------------------------------------------------

async function upload(kind, publicPath) {
  const file = resolve(root, "public", publicPath.replace(/^\//, ""));
  if (!existsSync(file)) return undefined;
  if (!write) return { _type: kind, asset: { _type: "reference", _ref: "dry-run" } };
  const asset = await client.assets.upload(kind, createReadStream(file), { filename: basename(file) });
  return { _type: kind, asset: { _type: "reference", _ref: asset._id } };
}

// --- Documents ----------------------------------------------------------------------------------

const toDate = (iso) => (iso ? `${iso}T09:00:00.000Z` : undefined);

async function postDoc(type, post, folder) {
  const markdown = readFileSync(resolve(root, "content", folder, `${post.slug}.mdx`), "utf8");
  const doc = {
    _id: `import-${type}-${post.slug}`,
    _type: type,
    title: post.title,
    slug: { _type: "slug", current: post.slug },
    excerpt: post.excerpt,
    category: post.category,
    publishedAt: toDate(post.date),
    updatedAt: toDate(post.updated),
    author: post.author,
    tone: post.tone,
    body: toPortableText(markdown),
    faqs: post.faqs?.map((faq) => ({ _type: "faq", _key: key(), q: faq.q, a: faq.a })),
  };
  if (post.seoTitle) doc.seo = { _type: "seo", metaTitle: post.seoTitle };
  if (post.image) doc.image = await upload("image", post.image);
  return doc;
}

async function ebookDoc(ebook) {
  return {
    _id: `import-ebook-${ebook.slug}`,
    _type: "ebook",
    title: ebook.title,
    slug: { _type: "slug", current: ebook.slug },
    subtitle: ebook.subtitle,
    category: ebook.category,
    tone: ebook.tone,
    description: ebook.description,
    pages: ebook.pages,
    pdf: await upload("file", `/downloads/ebooks/${ebook.slug}.pdf`),
    learn: ebook.learn,
    chapters: ebook.chapters.map((chapter) => ({ _type: "object", _key: key(), title: chapter.title, summary: chapter.summary })),
    audience: ebook.audience,
  };
}

async function load(folder) {
  const module = await import(pathToFileURL(resolve(root, "content", folder, "posts.ts")).href);
  return module.posts;
}

// --- Run ----------------------------------------------------------------------------------------

const docs = [];
for (const post of await load("blog")) docs.push(await postDoc("blogPost", post, "blog"));
for (const post of await load("articles")) docs.push(await postDoc("article", post, "articles"));
for (const ebook of JSON.parse(readFileSync(resolve(root, "content/ebooks/data.json"), "utf8"))) docs.push(await ebookDoc(ebook));

// A slug already created in the Studio wins: skip the import for it so nothing is duplicated or overwritten.
const existing = write ? await client.fetch('*[_type in ["blogPost","article","ebook"] && !(_id in path("drafts.**"))]{_id,_type,"slug":slug.current}') : [];
const taken = new Set(existing.map((doc) => `${doc._type}:${doc.slug}`));

let created = 0;
let skipped = 0;
for (const doc of docs) {
  const label = `${doc._type.padEnd(9)} ${doc.slug.current}`;
  if (taken.has(`${doc._type}:${doc.slug.current}`)) {
    console.log(`skip     ${label} (already in the Studio)`);
    skipped++;
  } else if (!write) {
    console.log(`would add ${label}${doc.body ? `  [${doc.body.length} blocks]` : ""}`);
    created++;
  } else {
    await client.createIfNotExists(doc);
    console.log(`added    ${label}`);
    created++;
  }
}

console.log(`\n${write ? "Done" : "Preview only, nothing changed"}: ${created} ${write ? "added" : "to add"}, ${skipped} skipped.`);
if (!write) console.log("Run again with --write to import.");
