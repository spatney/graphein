import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './app.css';

const params = new URLSearchParams(window.location.search);
const root = document.getElementById('root')!;

if (params.has('shot')) {
  // One chart and nothing else, for the screenshot tests.
  void import('./shot').then(({ mountShot }) => mountShot(root, params));
} else {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
