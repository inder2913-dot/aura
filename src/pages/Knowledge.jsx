import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { useApp } from '../App.jsx';
import { api, apiBlobUrl } from '../api.js';
import { Icon, Loadable, PageHead, Spinner, ago, useApi, useToast } from '../ui.jsx';

// #/knowledge                      FAQs, popular, recently updated, topics + search
// #/knowledge/search/<text>        search results (also ?topic=<category id> via /topic/<id>/<name>)
// #/knowledge/topic/<id>/<name>    articles in one topic
// #/knowledge/article/<id|KB...>   one article, read inside Aura
export default function Knowledge({ arg }) {
  const { go } = useApp();
  const [view, a1, ...rest] = (arg || '').split('/');
  const text = view === 'search' ? decodeURIComponent([a1, ...rest].join('/') || '') : '';
  const topic = view === 'topic' ? { id: a1, name: decodeURIComponent(rest.join('/') || '') } : null;
  const [box, setBox] = useState(text);
  useEffect(() => setBox(text), [text]);
  const submit = (e) => { e.preventDefault(); const t = box.trim(); if (t) go(`knowledge/search/${encodeURIComponent(t)}`); };

  return (
    <>
      <PageHead title="Knowledge" sub="Answers, how-to guides and FAQs from the IT knowledge base." source="ServiceNow" />
      <form className="kb-search" onSubmit={submit} role="search">
        <Icon name="search" />
        <input value={box} onChange={(e) => setBox(e.target.value)} placeholder="Search for an answer, e.g. reset password, VPN, printer" aria-label="Search knowledge" />
        <button className="btn primary" type="submit" disabled={!box.trim()}>Search</button>
      </form>
      {view === 'article' && a1 ? <Article id={a1} />
        : view === 'search' ? <Results path={`/kb/search?q=${encodeURIComponent(text)}`} title={`Results for "${text}"`} />
          : topic ? <Results path={`/kb/search?category=${encodeURIComponent(topic.id)}`} title={topic.name || 'Topic'} />
            : <Overview />}
    </>
  );
}

function Overview() {
  const q = useApi('/kb');
  const [open, setOpen] = useState(null);
  return (
    <Loadable q={q} label="Loading the knowledge base…">
      {(d) => (
        <>
          {d.topics.length > 0 && (
            <section className="kb-topics" aria-label="Topics">
              {d.topics.map((t) => <a key={t.id} className="kb-topic" href={`#/knowledge/topic/${t.id}/${encodeURIComponent(t.name)}`}><b>{t.name}</b><small>{t.count} article{t.count === 1 ? '' : 's'}</small></a>)}
            </section>
          )}
          <div className="kb-grid">
            <section className="card">
              <div className="card-head"><h2>Frequently asked questions</h2></div>
              {d.faqs.length === 0 ? <p className="muted">No FAQs yet.</p> : (
                <ul className="kb-faq">
                  {d.faqs.map((a) => (
                    <li key={a.id} className={open === a.id ? 'open' : ''}>
                      <button type="button" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)}>
                        <span>{a.title}</span><span className="chev" aria-hidden>▸</span>
                      </button>
                      {open === a.id && <div className="kb-faq-body"><ArticleBody id={a.id} /></div>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <div className="kb-side">
              <section className="card">
                <div className="card-head"><h2>Most viewed</h2></div>
                <ArticleList items={d.popular} empty="No articles yet." showViews />
              </section>
              <section className="card">
                <div className="card-head"><h2>Recently updated</h2></div>
                <ArticleList items={d.recent} empty="Nothing new." />
              </section>
            </div>
          </div>
        </>
      )}
    </Loadable>
  );
}

function Results({ path, title }) {
  const q = useApi(path);
  return (
    <section className="card">
      <div className="card-head"><h2>{title}</h2><a href="#/knowledge"><Icon name="arrow" size={14} /> All topics</a></div>
      <Loadable q={q} label="Searching…">
        {(items) => items.length === 0 ? (
          <div className="kb-none">
            <p>No articles match. Try other words, or ask us directly.</p>
            <div className="card-actions"><a className="btn ghost sm" href="#/chat"><Icon name="chat" size={16} /> Chat with us</a><a className="btn primary sm" href="#/tickets/new"><Icon name="ticket" size={16} /> Report an issue</a></div>
          </div>
        ) : <ArticleList items={items} showViews />}
      </Loadable>
    </section>
  );
}

const ArticleList = ({ items, empty, showViews }) =>
  !items.length ? <p className="muted">{empty}</p> : (
    <ul className="list">
      {items.map((a) => (
        <li key={a.id}><a className="list-row" href={`#/knowledge/article/${a.id}`}>
          <span><b>{a.title}</b><small>{[a.number, a.category, `updated ${ago(a.updated)}`].filter(Boolean).join(' · ')}</small></span>
          {showViews && a.views > 0 && <small className="muted kb-views"><Icon name="eye" size={14} /> {a.views}</small>}
        </a></li>
      ))}
    </ul>
  );

function Article({ id }) {
  const q = useApi(`/kb/articles/${encodeURIComponent(id)}`, [id]);
  return (
    <Loadable q={q} label="Opening the article…">
      {(a) => (
        <div className="kb-article-layout">
          <article className="card kb-article">
            <div className="kb-crumbs"><a href="#/knowledge">Knowledge</a>{a.category && <> <span aria-hidden>›</span> <span>{a.category}</span></>}</div>
            <h2 className="kb-title">{a.title}</h2>
            <p className="muted kb-meta">{a.number} · updated {ago(a.updated)}{a.views ? ` · ${a.views} views` : ''}</p>
            <Html html={a.html} />
            <Feedback id={a.id} />
          </article>
          <aside className="kb-side">
            <section className="card">
              <div className="card-head"><h2>Still need help?</h2></div>
              <a className="btn primary block" href="#/tickets/new"><Icon name="ticket" size={16} /> Report an issue</a>
              <a className="btn ghost block" href="#/chat"><Icon name="chat" size={16} /> Chat with us</a>
              <a className="btn ghost block" href={a.url} target="_blank" rel="noreferrer"><Icon name="external" size={16} /> Open in ServiceNow</a>
            </section>
            {a.related.length > 0 && (
              <section className="card">
                <div className="card-head"><h2>Related</h2></div>
                <ArticleList items={a.related} />
              </section>
            )}
          </aside>
        </div>
      )}
    </Loadable>
  );
}

// Article text from an FAQ row (loaded when opened).
function ArticleBody({ id }) {
  const q = useApi(`/kb/articles/${id}`, [id]);
  if (q.error) return <p className="muted">{q.error}</p>;
  if (!q.data) return <Spinner label="Loading…" />;
  return (
    <>
      <Html html={q.data.html} />
      <p className="kb-faq-foot"><a href={`#/knowledge/article/${id}`}>Open the full article <Icon name="arrow" size={14} /></a></p>
    </>
  );
}

// Article HTML from ServiceNow, cleaned with DOMPurify (no scripts, handlers, forms or frames).
// Attachment images ("aura-att:<id>") are loaded through Aura's API with the user's sign-in.
function Html({ html }) {
  const ref = useRef(null);
  const clean = useMemo(() => DOMPurify.sanitize(html || '', {
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|#|aura-att:)/i,
  }), [html]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const urls = [];
    el.querySelectorAll('a[href]').forEach((a) => {
      if (!a.getAttribute('href').startsWith('#')) { a.target = '_blank'; a.rel = 'noreferrer'; }
    });
    el.querySelectorAll('img[src^="aura-att:"]').forEach((img) => {
      const id = img.getAttribute('src').slice(9);
      img.removeAttribute('src');
      img.alt ||= 'Article image';
      apiBlobUrl(`/kb/attachments/${id}`).then((u) => { urls.push(u); img.src = u; }, () => { img.alt = 'Image not available'; });
    });
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [clean]);
  return <div ref={ref} className="kb-html" dangerouslySetInnerHTML={{ __html: clean }} />;
}

function Feedback({ id }) {
  const toast = useToast();
  const [state, setState] = useState(null); // null | 'yes' | 'no' | 'sent'
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (helpful, note = '') => {
    setBusy(true);
    try {
      await api(`/kb/articles/${id}/feedback`, { method: 'POST', body: { helpful, comment: note } });
      setState('sent');
      toast('Thanks for the feedback.');
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  if (state === 'sent') return <p className="kb-feedback ok-line"><Icon name="check" /> Thanks, your feedback helps us improve this article.</p>;
  return (
    <div className="kb-feedback">
      <span>Was this helpful?</span>
      <button className={`btn ghost sm ${state === 'yes' ? 'on' : ''}`} disabled={busy} onClick={() => send(true)}><Icon name="thumbsUp" size={16} /> Yes</button>
      <button className={`btn ghost sm ${state === 'no' ? 'on' : ''}`} disabled={busy} onClick={() => setState('no')}><Icon name="thumbsDown" size={16} /> No</button>
      {state === 'no' && (
        <form className="kb-feedback-form" onSubmit={(e) => { e.preventDefault(); send(false, comment.trim()); }}>
          <label htmlFor={`fb-${id}`}>What was missing or wrong? (optional)</label>
          <textarea id={`fb-${id}`} rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div><button className="btn primary sm" disabled={busy} type="submit">Send feedback</button></div>
        </form>
      )}
    </div>
  );
}

