import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ProgressWindowApp } from './components/ProgressWindowApp';
import { NewDownloadWindowApp } from './components/NewDownloadWindowApp';
import './index.css';

const root = createRoot(document.getElementById('root')!);
const params = new URLSearchParams(window.location.search);

if (params.get('window') === 'progress') {
  root.render(<ProgressWindowApp />);
} else if (params.get('window') === 'new-download') {
  root.render(<NewDownloadWindowApp />);
} else {
  root.render(<App />);
}
