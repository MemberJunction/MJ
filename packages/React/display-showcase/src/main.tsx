import '@fortawesome/fontawesome-free/css/all.min.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@memberjunction/ui-primitives-core/styles/tokens.css';
import '@memberjunction/display-core/display-tokens.css';
import '@memberjunction/display-react/display-react.css';
import '@memberjunction/forms-core/forms.css';
import '@memberjunction/artifacts-core/artifacts.css';
import '@memberjunction/artifacts-react/artifacts-react.css';
import '@memberjunction/html-editor-core/html-editor.css';
import '@memberjunction/whiteboard-core/whiteboard.css';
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
