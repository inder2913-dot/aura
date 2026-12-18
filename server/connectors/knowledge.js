// ServiceNow knowledge base (KMDB): search, FAQs, popular articles, one article, its images, feedback.
//
// Aura reads kb_knowledge with its service account, which can see more than an employee may. So it
// only ever returns articles everyone may read: published, not expired, with no "Can read" user
// criteria on the article, and not in a knowledge base that has "Can read" user criteria
// (kb_uc_can_read_mtom). SN_KB_IDS can narrow it further to chosen knowledge bases.
import { config } from '../config.js';
import { snow, getCaller, authHeader } from './servicenow.js';

const sn = config.servicenow;
const q = (o) => new URLSearchParams({ sysparm_display_value: 'true', sysparm_exclude_reference_link: 'true', ...o });
const LIST_FIELDS = 'sys_id,number,short_description,kb_category,kb_knowledge_base,sys_view_count,sys_updated_on,rating,meta';
const today = () => new Date().toISOString().slice(0, 10);
// Text a user types goes into an encoded query: drop the characters that would start a new condition.
const clean = (s) => String(s || '').replace(/[\^\n\r=<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
const ID = /^[0-9a-f]{32}$/i;

// Knowledge bases with reader restrictions, refreshed every 10 minutes.
let restricted = { at: 0, ids: [] };
async function restrictedKbs() {
  if (Date.now() - restricted.at < 10 * 60_000) return restricted.ids;
  try {
    const rows = await snow(`/api/now/table/kb_uc_can_read_mtom?${q({ sysparm_fields: 'kb_knowledge_base', sysparm_display_value: 'false', sysparm_limit: '500' })}`);
    const ids = [...new Set(rows.map((r) => (typeof r.kb_knowledge_base === 'object' ? r.kb_knowledge_base.value : r.kb_knowledge_base)).filter(Boolean))];
    restricted = { at: Date.now(), ids };
  } catch (e) {
    console.error(`[knowledge] could not read knowledge base restrictions: ${e.message}`);
    restricted = { at: Date.now(), ids: restricted.ids };
  }
  return restricted.ids;
}

async function base() {
  const parts = [
    'workflow_state=published',
    'active=true',
    `valid_to>=${today()}^ORvalid_toISEMPTY`,
    'can_read_user_criteriaISEMPTY',
  ];
  const allow = (sn.kbIds || '').split(',').map((s) => s.trim()).filter((s) => ID.test(s));
  if (allow.length) parts.push(`kb_knowledge_baseIN${allow.join(',')}`);
  const deny = await restrictedKbs();
  if (deny.length) parts.push(`kb_knowledge_baseNOT IN${deny.join(',')}`);
  return parts.join('^');
}

const portalUrl = (number) => `${sn.instance}${sn.portalPath}?id=kb_article_view&sysparm_article=${encodeURIComponent(number)}`;
const shape = (a) => ({
  id: a.sys_id,
  number: a.number,
  title: a.short_description,
  category: a.kb_category || null,
  base: a.kb_knowledge_base || null,
  views: Number(a.sys_view_count) || 0,
  updated: a.sys_updated_on,
  rating: a.rating ? Number(a.rating) : null,
  url: portalUrl(a.number),
});

async function list(extra, { limit = 10, order = 'ORDERBYDESCsys_view_count' } = {}) {
  const query = [await base(), extra, order].filter(Boolean).join('^');
  return (await snow(`/api/now/table/kb_knowledge?${q({ sysparm_query: query, sysparm_fields: LIST_FIELDS, sysparm_limit: String(limit) })}`)).map(shape);
}

// Home of the Knowledge page: FAQs, most viewed, recently updated, and topics with counts.
export async function overview() {
  const [faqs, popular, recent, topics] = await Promise.all([
    list(sn.kbFaqQuery, { limit: 12 }),
    list('', { limit: 8 }),
    list('', { limit: 6, order: 'ORDERBYDESCsys_updated_on' }),
    categories(),
  ]);
  return { faqs, popular, recent, topics };
}

async function categories() {
  try {
    const r = await snow(`/api/now/stats/kb_knowledge?${new URLSearchParams({ sysparm_query: await base(), sysparm_group_by: 'kb_category', sysparm_count: 'true', sysparm_display_value: 'false' })}`);
    const counts = (Array.isArray(r) ? r : [])
      .map((g) => ({ id: (g.groupby_fields || [])[0]?.value || '', count: Number(g.stats?.count) || 0 }))
      .filter((c) => ID.test(c.id) && c.count)
      .sort((a, b) => b.count - a.count)
      .slice(0, 16);
    if (!counts.length) return [];
    const names = await snow(`/api/now/table/kb_category?${q({ sysparm_query: `sys_idIN${counts.map((c) => c.id).join(',')}`, sysparm_fields: 'sys_id,label,full_category', sysparm_limit: '20' })}`);
    const by = Object.fromEntries(names.map((n) => [n.sys_id, n.label || n.full_category]));
    return counts.map((c) => ({ ...c, name: by[c.id] || 'Other' }));
  } catch (e) {
    console.error(`[knowledge] topics: ${e.message}`);
    return [];
  }
}

// Search: every word must appear in the title, body or keywords. Title matches rank first.
export async function search({ text, category, faq } = {}) {
  const words = clean(text).split(' ').filter((w) => w.length > 1).slice(0, 5);
  const conds = words.map((w) => `short_descriptionLIKE${w}^ORtextLIKE${w}^ORmetaLIKE${w}`);
  if (category && ID.test(category)) conds.push(`kb_category=${category}`);
  if (faq) conds.push(sn.kbFaqQuery);
  if (!conds.length) return [];
  const rows = await list(conds.join('^'), { limit: 40 });
  const score = (a) => words.reduce((n, w) => n + (a.title.toLowerCase().includes(w.toLowerCase()) ? 10 : 1), 0) + Math.log10(a.views + 1);
  return rows.sort((a, b) => score(b) - score(a)).slice(0, 25);
}

// One article, by sys_id or KB number. Images and links inside it are pointed at Aura.
export async function article(user, idOrNumber) {
  const key = ID.test(idOrNumber) ? `sys_id=${idOrNumber}` : /^KB\d{4,}$/i.test(idOrNumber) ? `number=${idOrNumber.toUpperCase()}` : null;
  if (!key) throw Object.assign(new Error('Article not found'), { status: 404 });
  const [a] = await snow(`/api/now/table/kb_knowledge?${q({ sysparm_query: `${await base()}^${key}`, sysparm_fields: `${LIST_FIELDS},text,author,published`, sysparm_limit: '1' })}`);
  if (!a) throw Object.assign(new Error("This article isn't available. It may have been retired or be restricted."), { status: 404 });
  recordView(user, a.sys_id); // counts the view in ServiceNow; never blocks the page
  const related = a.kb_category ? (await list(`kb_category.label=${clean(a.kb_category)}^sys_id!=${a.sys_id}`, { limit: 5 }).catch(() => [])) : [];
  return { ...shape(a), html: rewrite(a.text || ''), author: a.author || null, published: a.published || null, related };
}

function rewrite(html) {
  return String(html)
    // Images stored as attachments: served through Aura (the browser can't sign in to ServiceNow here).
    .replace(/(src=["'])(?:https?:\/\/[^"']*)?\/?sys_attachment\.do\?sys_id=([0-9a-f]{32})[^"']*(["'])/gi, '$1aura-att:$2$3')
    // Links to other articles: open them in Aura.
    .replace(/(href=["'])[^"']*(?:sysparm_article=|kb_article(?:_view)?[^"']*sysparm_article=)(KB\d+)[^"']*(["'])/gi, '$1#/knowledge/article/$2$3')
    .replace(/(href=["'])[^"']*sys_kb_id=([0-9a-f]{32})[^"']*(["'])/gi, '$1#/knowledge/article/$2$3')
    // Any other ServiceNow-relative link or image: make it absolute.
    .replace(/((?:href|src)=["'])\/(?!\/)/gi, `$1${sn.instance}/`);
}

function recordView(user, articleId) {
  getCaller(user)
    .then((caller) => snow(`/api/now/table/kb_use?${q({})}`, { method: 'POST', body: { article: articleId, user: caller, viewed: 'true' } }))
    .catch((e) => console.error(`[knowledge] view not recorded: ${e.message.slice(0, 200)}`));
}

// An image attached to a readable article.
export async function attachment(id) {
  if (!ID.test(id)) throw Object.assign(new Error('Not found'), { status: 404 });
  const meta = await snow(`/api/now/attachment/${id}`).catch(() => null);
  if (!meta || meta.table_name !== 'kb_knowledge' || !/^image\//.test(meta.content_type || '')) throw Object.assign(new Error('Not found'), { status: 404 });
  const ok = await snow(`/api/now/table/kb_knowledge?${q({ sysparm_query: `${await base()}^sys_id=${meta.table_sys_id}`, sysparm_fields: 'sys_id', sysparm_limit: '1' })}`);
  if (!ok.length) throw Object.assign(new Error('Not found'), { status: 404 });
  const res = await fetch(`${sn.instance}/api/now/attachment/${id}/file`, { headers: { Authorization: await authHeader() } });
  if (!res.ok) throw Object.assign(new Error('Not found'), { status: 404 });
  return { type: meta.content_type, data: Buffer.from(await res.arrayBuffer()) };
}

// "Was this helpful?" -> kb_feedback, which is what ServiceNow's own portal writes.
export async function feedback(user, articleId, { helpful, comment }) {
  if (!ID.test(articleId)) throw Object.assign(new Error('Article not found'), { status: 404 });
  const ok = await snow(`/api/now/table/kb_knowledge?${q({ sysparm_query: `${await base()}^sys_id=${articleId}`, sysparm_fields: 'sys_id', sysparm_limit: '1' })}`);
  if (!ok.length) throw Object.assign(new Error('Article not found'), { status: 404 });
  const caller = await getCaller(user);
  await snow(`/api/now/table/kb_feedback?${q({})}`, {
    method: 'POST',
    body: { article: articleId, user: caller, useful: helpful ? 'yes' : 'no', comments: comment || '', flagged: helpful ? 'false' : String(!!comment) },
  });
  return { ok: true };
}
