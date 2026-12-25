import { useState, type FormEvent } from 'react';
import type { MJAPIConnectionSettings } from '../lib/mjapi-config.js';

export interface ConnectionBarProps {
  Settings: MJAPIConnectionSettings;
  IsConnecting: boolean;
  IsConnected: boolean;
  OnConnect: (nextSettings: MJAPIConnectionSettings) => void;
  OnDisconnect: () => void;
}

/** Collapsible connection & auth bar targeting live MJAPI (`:4085` by default). */
export function ConnectionBar(props: ConnectionBarProps) {
  const { Settings, IsConnecting, IsConnected, OnConnect, OnDisconnect } = props;
  const [baseUrl, setBaseUrl] = useState(Settings.BaseUrl);
  const [token, setToken] = useState(Settings.Token);
  const [apiKey, setApiKey] = useState(Settings.UserApiKey);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    OnConnect({
      ...Settings,
      BaseUrl: baseUrl.trim(),
      Token: token.trim(),
      UserApiKey: apiKey.trim(),
    });
  };

  return (
    <form
      id="showcase-connection-panel"
      className="showcase-connection-bar"
      aria-label="MJAPI connection settings"
      onSubmit={handleSubmit}
      data-testid="connection-bar"
    >
      <div className="showcase-field showcase-field-grow">
        <label className="showcase-label" htmlFor="mjapi-url-input">
          MJAPI URL
        </label>
        <input
          id="mjapi-url-input"
          className="showcase-input"
          type="url"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="http://localhost:4085"
          required
          data-testid="mjapi-url-input"
        />
      </div>

      <div className="showcase-field showcase-field-grow">
        <label className="showcase-label" htmlFor="mjapi-apikey-input">
          User API Key (optional mj_sk_*)
        </label>
        <input
          id="mjapi-apikey-input"
          className="showcase-input"
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="mj_sk_..."
          autoComplete="off"
          data-testid="mjapi-apikey-input"
        />
      </div>

      <div className="showcase-field showcase-field-grow">
        <label className="showcase-label" htmlFor="mjapi-token-input">
          Bearer JWT (optional)
        </label>
        <input
          id="mjapi-token-input"
          className="showcase-input"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="eyJ..."
          autoComplete="off"
          data-testid="mjapi-token-input"
        />
      </div>

      <div className="showcase-header-actions">
        <button
          type="submit"
          className="showcase-btn"
          data-variant="primary"
          disabled={IsConnecting}
          data-testid="connect-btn"
        >
          {IsConnecting ? 'Connecting...' : IsConnected ? 'Reconnect' : 'Connect'}
        </button>
        {IsConnected ? (
          <button
            type="button"
            className="showcase-btn"
            onClick={OnDisconnect}
            data-testid="disconnect-btn"
          >
            Disconnect
          </button>
        ) : null}
      </div>
    </form>
  );
}
