import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import Landing from './pages/Landing.tsx';
import Success from './pages/Success.tsx';
import './index.css';

function Router() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  if (path === '/app') return <App />;
  if (path === '/success') return <Success />;
  return <Landing />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router />
  </StrictMode>,
);
