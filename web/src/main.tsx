import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components/shell.css';
import './styles/components/controls.css';
import './styles/components/receipts.css';
import './styles/components/forms.css';
import './styles/components/chart.css';
import './styles/components/overlays.css';
import './styles/components/screens.css';
import App from './App';
import { registerServiceWorker } from './offline';

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
registerServiceWorker();
