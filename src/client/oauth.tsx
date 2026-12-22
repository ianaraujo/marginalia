import { useEffect, useState } from 'react';
import { BookOpen, CircleUserRound, NotebookPen, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, Logo, message } from './ui';
import './oauth.css';

export function Consent() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function decide(allow: boolean) {
    setBusy(true);
    try {
      const result = await api<{ redirect: string }>('oauth/consent', 'POST', {
        query: location.search,
        allow,
      });
      location.replace(result.redirect);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <main className="permission-page">
      <Logo />
      <section className="card permission">
        <div className="eyebrow">
          <ShieldCheck /> Library access
        </div>
        <h2>Connect ChatGPT?</h2>
        <p>Only allow access if you started this connection in your own ChatGPT account.</p>
        <ul>
          <li>
            <BookOpen />
            Read and search your entire library, including unread chapters.
          </li>
          <li>
            <NotebookPen />
            Read and add Markdown notes at your current position.
          </li>
          <li>
            <RefreshCw />
            View and update progress using a phrase you provide.
          </li>
        </ul>
        <p>
          Access lasts up to 90 days. You can disconnect ChatGPT at any time under{' '}
          <strong>Agent access</strong>.
        </p>
        <small>After your choice, you’ll return to chatgpt.com.</small>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer>
          <button className="secondary" disabled={busy} onClick={() => decide(false)}>
            Deny
          </button>
          <button className="primary" disabled={busy} onClick={() => decide(true)}>
            Allow access
          </button>
        </footer>
      </section>
    </main>
  );
}

type Connection = { id: string; created: string; expires: string };
export function Connections() {
  const [items, setItems] = useState<Connection[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    api<Connection[]>('oauth/connections')
      .then(setItems)
      .catch((e) => setError(message(e)));
  }, []);
  async function revoke(item: Connection) {
    if (!confirm('Disconnect this ChatGPT connection? Its access and refresh tokens will stop working.'))
      return;
    try {
      await api(`oauth/connections/${item.id}`, 'DELETE');
      setItems((prev) => prev?.filter((c) => c.id !== item.id));
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <>
      <h4>Connected apps</h4>
      {!error && !items?.length && (
        <small>{items ? 'No connected apps yet.' : 'Loading connections…'}</small>
      )}
      {items?.map((c) => (
        <div key={c.id} className="connection">
          <CircleUserRound />
          <div>
            <strong>ChatGPT</strong>
            <small>
              Connected {new Date(c.created).toLocaleString()}
              <br />
              Expires {new Date(c.expires).toLocaleDateString()}
            </small>
          </div>
          <button className="danger" onClick={() => revoke(c)}>
            Disconnect
          </button>
        </div>
      ))}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}
