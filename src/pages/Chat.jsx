import { useApp } from '../App.jsx';
import { Icon, NotConnected, PageHead } from '../ui.jsx';

export default function Chat() {
  const { cfg } = useApp();
  // The page fills the window below the top bar, so the chat itself scrolls, never the page.
  return (
    <div className="chat-page">
      <PageHead title="Chat with us" sub="Our virtual agent answers instantly and hands you to a live agent when needed." source="ServiceNow Virtual Agent">
        {cfg.chat.embedUrl && <a className="btn ghost" href={cfg.chat.embedUrl} target="_blank" rel="noopener noreferrer"><Icon name="arrow" size={16} /> Open in a new window</a>}
      </PageHead>
      {cfg.chat.embedUrl ? (
        <section className="card chat-frame"><iframe title="ServiceNow Virtual Agent" src={cfg.chat.embedUrl} allow="clipboard-write; microphone" /></section>
      ) : <NotConnected system="ServiceNow Virtual Agent" />}
      {cfg.chat.embedUrl && <p className="chat-hint muted"><Icon name="chat" size={14} /> If ServiceNow asks you to sign in, do it once here. The chat then continues in this window.</p>}
    </div>
  );
}
