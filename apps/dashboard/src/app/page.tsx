"use client";

import { useEffect, useState } from "react";

interface AllowlistEntry {
  guildId: string;
  enabled: boolean;
  reason: string | null;
  createdAt: string;
}

function csrfToken(): string {
  const entry = document.cookie.split("; ").find((cookieValue) => cookieValue.startsWith("act_csrf="));
  return entry ? decodeURIComponent(entry.slice("act_csrf=".length)) : "";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.headers ?? {}),
      ...(init?.method && init.method !== "GET" ? { "x-act-csrf": csrfToken() } : {}),
    },
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export default function Home() {
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [entries, setEntries] = useState<AllowlistEntry[]>([]);
  const [guildId, setGuildId] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    const owner = await request<{ ownerDiscordId: string }>("/api/owner");
    setOwnerId(owner.ownerDiscordId);
    setEntries(await request<AllowlistEntry[]>("/api/guilds/allowlist"));
  };

  useEffect(() => {
    if (window.location.hash === "#access-denied") {
      setError("This dashboard is private to the configured ACT owner. Sign in with the authorized Discord account.");
      window.history.replaceState(null, "", window.location.pathname);
    }

    void refresh()
      .catch((cause: unknown) => {
        if (cause instanceof Error && cause.message === "Owner authorization required") {
          setOwnerId(null);
          return;
        }
        setError(cause instanceof Error ? cause.message : "Could not load ACT");
      })
      .finally(() => setLoading(false));
  }, []);

  const mutate = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await operation();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The request failed");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await request<void>("/auth/logout", { method: "POST" });
      setOwnerId(null);
      setEntries([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not sign out");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <main className="shell"><p className="muted">Loading ACT control room…</p></main>;
  }

  if (!ownerId) {
    return (
      <main className="shell">
        <section className="hero-card">
          <div className="eyebrow">PRIVATE CONTROL ROOM</div>
          <h1>ACT</h1>
          <p>Advanced Discord Management Platform</p>
          <p className="muted">Sign in with the Discord account configured as the ACT owner.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <a className="button" href="/auth/discord">Continue with Discord</a>
        </section>
      </main>
    );
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <div className="eyebrow">PRIVATE CONTROL ROOM</div>
          <h1>ACT <span>Guild access</span></h1>
        </div>
        <button className="button button-secondary" type="button" disabled={busy} onClick={() => void signOut()}>
          Sign out
        </button>
      </header>

      <section className="summary">
        <div>
          <span className="label">Verified owner</span>
          <strong>{ownerId}</strong>
        </div>
        <div>
          <span className="label">Authorized guilds</span>
          <strong>{entries.filter((entry) => entry.enabled).length}</strong>
        </div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <div className="eyebrow">ACCESS CONTROL</div>
            <h2>Guild allowlist</h2>
          </div>
          <span className="badge">Owner managed</span>
        </div>
        <p className="muted">Only enabled guilds can use ACT. Removed or disabled guilds are denied by the bot, API, and background workers.</p>

        <form
          className="add-form"
          onSubmit={(event) => {
            event.preventDefault();
            void mutate(async () => {
              await request<AllowlistEntry>("/api/guilds/allowlist", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ guildId, reason }),
              });
              setGuildId("");
              setReason("");
            });
          }}
        >
          <label>
            <span>Discord guild ID</span>
            <input
              value={guildId}
              onChange={(event) => setGuildId(event.target.value)}
              inputMode="numeric"
              pattern="[0-9]{17,20}"
              placeholder="17–20 digit snowflake"
              required
            />
          </label>
          <label>
            <span>Reason <em>(optional)</em></span>
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              placeholder="Private server, test server…"
            />
          </label>
          <button className="button" type="submit" disabled={busy}>Authorize guild</button>
        </form>

        {error && <p className="error" role="alert">{error}</p>}

        <div className="guild-list">
          {entries.length === 0 ? (
            <p className="empty">No guilds authorized yet. Add a guild ID to begin.</p>
          ) : entries.map((entry) => (
            <article className="guild-row" key={entry.guildId}>
              <div className="guild-id">
                <strong>{entry.guildId}</strong>
                <span>{entry.reason ?? "No reason recorded"}</span>
              </div>
              <span className={`status ${entry.enabled ? "status-enabled" : "status-disabled"}`}>
                {entry.enabled ? "Enabled" : "Disabled"}
              </span>
              <div className="row-actions">
                <button
                  className="button button-secondary"
                  disabled={busy}
                  onClick={() => void mutate(async () => {
                    await request(`/api/guilds/allowlist/${entry.guildId}`, {
                      method: "PATCH",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ enabled: !entry.enabled }),
                    });
                  })}
                >
                  {entry.enabled ? "Disable" : "Enable"}
                </button>
                <button
                  className="button button-danger"
                  disabled={busy}
                  onClick={() => void mutate(async () => {
                    await request(`/api/guilds/allowlist/${entry.guildId}`, { method: "DELETE" });
                  })}
                >
                  Remove
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
      <footer>ACT · Owner authorization is checked server-side on every protected request.</footer>
    </main>
  );
}
