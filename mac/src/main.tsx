import {createRoot} from 'react-dom/client';
import {installTauriBackendShim} from './core/apiBase.ts';
import App from './App.tsx';
import './index.css';

installTauriBackendShim();

createRoot(document.getElementById('root')!).render(<App />);
