import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import { I18nProvider } from './i18n';
import { ThemeProvider } from './lib/theme';
import { ToastProvider } from './hooks/useToast';
import { Toast } from './components/common/Toast';
import { useToast } from './hooks/useToast';
import App from './app/App';
import './styles.css';

/**
 * The toast lives above `App` so a mutation on any page — and a message raised
 * before the app is authenticated — has somewhere to render.
 */
function Toaster() {
  const { toast } = useToast();
  return <Toast toast={toast} />;
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <ThemeProvider>
      <I18nProvider>
        <ToastProvider>
          <App />
          <Toaster />
        </ToastProvider>
      </I18nProvider>
    </ThemeProvider>
  </QueryClientProvider>,
);
