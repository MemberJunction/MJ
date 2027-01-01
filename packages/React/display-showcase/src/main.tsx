import '@memberjunction/connected-accounts-core/styles/styles.css';
import '@fortawesome/fontawesome-free/css/all.min.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@memberjunction/ui-primitives-core/styles/tokens.css';
import '@memberjunction/calendar-core/calendar-widgets.css';
import '@memberjunction/display-core/display-tokens.css';
import '@memberjunction/display-react/display-react.css';
import '@memberjunction/forms-core/forms.css';
import '@memberjunction/html-editor-core/styles.css';
import '@memberjunction/inbox-core/inbox-tokens.css';
import '@memberjunction/inbox-core/inbox-widgets.css';
import '@memberjunction/record-preview-core/styles.css';
import '@memberjunction/record-digests-core/styles.css';
import './styles/app.css';
import { InstallLayerXRay } from '@memberjunction/display-core/dom';
import { App } from './components/App.js';

if (import.meta.env.DEV) {
  InstallLayerXRay();
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element "#root" not found in index.html.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
