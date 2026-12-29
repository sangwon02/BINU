import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// 휴대폰 알림음의 기본값(1번)과 같은 소리.
import alertSound from '../../../app-rn/assets/sounds/binu_sound_1.wav';
import { App } from './App';
import './styles.css';

window.binu.onSound(() => void new Audio(alertSound).play().catch(() => undefined));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
