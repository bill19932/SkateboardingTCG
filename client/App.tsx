import "./global.css";

import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";

const queryClient = new QueryClient();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      {/* Toaster/Sonner temporarily disabled due to runtime hook issues */}
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Index />} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

// Mount app with guarded error handling to avoid unhandled exceptions crashing the dev overlay
const rootEl = document.getElementById('root');
try {
  if (!rootEl) throw new Error('Root element not found');
  const root = createRoot(rootEl);
  root.render(<App />);
} catch (err) {
  // Log and show a simple fallback UI to avoid Vite error overlay internal failures
  try { console.error('App render error', err); } catch {}
  if (rootEl) {
    try {
      rootEl.innerHTML = `<div style="padding:24px;font-family:monospace;color:#fff;background:#900;">Application failed to load:<pre style="white-space:pre-wrap;color:#fff">${String(err)}</pre></div>`;
    } catch {}
  }
}

// Global handlers to catch unexpected errors and rejections
window.addEventListener('error', (ev) => {
  try { console.error('Global error captured', ev.error || ev.message, ev); } catch {}
});
window.addEventListener('unhandledrejection', (ev) => {
  try { console.error('Unhandled rejection', ev.reason); } catch {}
});
