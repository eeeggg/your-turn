import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { connect } from '@/webview/Messaging';
import { ChatView } from '@/webview/views/ChatView';
import { MermaidAppearance } from '@/webview/views/Markdown';
import { StoreContext } from '@/webview/views/StoreContext';

const { store, start } = connect((action, apply) => {
  if (action.type === 'markdownImageMounted' || action.type === 'markdownImageUnmounted') {
    apply();
  } else {
    flushSync(apply);
  }
});
document.addEventListener('click', () => store.dispatch({ type: 'pickersClosed' }));

const container = document.getElementById('chatView');
if (!container) {
  throw new Error('The webview page has no #chatView.');
}
const root = createRoot(container);
flushSync(() =>
  root.render(
    <StoreContext value={store}>
      <MermaidAppearance><ChatView /></MermaidAppearance>
    </StoreContext>,
  ),
);

start();
