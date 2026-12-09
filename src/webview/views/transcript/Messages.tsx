import { memo, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CopiedIcon, useCopy } from '@/webview/views/elements/Copy';
import { Markdown } from '@/webview/views/Markdown';
import type { AgentMessage } from '@/webview/state/Transcript';

export function AgentImageView({ src, alt = 'Image from agent', reference, fallback }: { src: string | null; alt?: string; reference?: true | undefined; fallback?: string | undefined }) {
  const [image, setImage] = useState({ src, failed: false });
  if (image.src !== src) {
    setImage({ src, failed: false });
  }
  const failed = image.src === src && image.failed;
  return src && !failed
    ? <img src={src} alt={alt} className="h-auto w-auto max-h-96 max-w-full self-start object-contain" onError={() => setImage({ src, failed: true })} />
    : <span role="img" aria-label={`${alt}: ${reference ? 'Image reference not displayed' : failed ? 'Image not displayed: browser could not render it' : `Image not displayed${fallback ? `: ${fallback}` : ''}`}`}>
      {reference ? 'Image reference not displayed' : failed ? 'Image not displayed: browser could not render it' : `Image not displayed${fallback ? `: ${fallback}` : ''}`}
    </span>;
}

export const AgentMessageView = memo(function AgentMessageView({ message, streaming }: { message: AgentMessage; streaming: boolean }) {
  return (
    <CopyableMessage author="agent" markdown={message.text} className="max-w-[95%] rounded-lg px-3 py-2 leading-normal self-start border border-border bg-card wrap-anywhere">
      <Markdown key={message.markdownRevision ?? 0} text={message.text} streaming={streaming} />
    </CopyableMessage>
  );
});

export function CopyableMessage({
  author,
  markdown,
  className,
  children,
}: {
  author: 'agent' | 'user';
  markdown: string;
  className: string;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <div
      className={`message ${author} group relative pr-8 ${className}`}
    >
      <div ref={contentRef} className="message-content">{children}</div>
      <CopyMessageButton author={author} markdown={markdown} contentRef={contentRef} />
    </div>
  );
}

function CopyMessageButton({
  author,
  markdown,
  contentRef,
}: {
  author: 'agent' | 'user';
  markdown: string;
  contentRef: RefObject<HTMLDivElement | null>;
}) {
  const { copied, announcement, copy } = useCopy();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [menuOpen]);

  const copyText = () => copy(contentRef.current?.innerText || contentRef.current?.textContent || '', 'Copied text', 'Could not copy message');
  const copyMarkdown = () => copy(markdown, 'Copied Markdown', 'Could not copy message');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={author === 'agent' ? 'Copy options' : 'Copy message'}
        aria-expanded={author === 'agent' ? menuOpen : undefined}
        aria-controls={author === 'agent' ? menuId : undefined}
        title={author === 'agent' ? 'Copy options' : 'Copy message'}
        className="message-copy absolute top-1 right-1 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-sm bg-transparent text-current opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:pointer-events-auto pointer-events-none hover:bg-toolbar-hover focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-ring motion-reduce:transition-none"
        onClick={() => author === 'agent' ? setMenuOpen((open) => !open) : void copyText()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && menuOpen) {
            event.preventDefault();
            setMenuOpen(false);
          }
        }}
      >
        <span className={`inline-flex transition-transform duration-150 motion-reduce:transition-none ${copied ? 'scale-100' : 'scale-90'}`}>
          <CopiedIcon copied={copied} size={14} />
        </span>
      </button>
      {author === 'agent' && <div
        ref={menuRef}
        id={menuId}
        role="group"
        aria-label="Copy options"
        className={`${menuOpen ? 'flex' : 'hidden'} absolute top-8 right-1 z-20 min-w-32 flex-col rounded-sm border border-popover-border bg-popover p-1 text-control text-popover-foreground shadow-popover`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setMenuOpen(false);
            triggerRef.current?.focus();
          }
        }}
      >
        <button
          type="button"
          className="cursor-pointer rounded-sm px-2 py-1 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-1 focus-visible:outline-ring"
          onClick={() => {
            setMenuOpen(false);
            triggerRef.current?.focus();
            void copyText();
          }}
        >
          Copy
        </button>
        <button
          type="button"
          className="cursor-pointer rounded-sm px-2 py-1 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-1 focus-visible:outline-ring"
          onClick={() => {
            setMenuOpen(false);
            triggerRef.current?.focus();
            void copyMarkdown();
          }}
        >
          Copy Markdown
        </button>
      </div>}
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
    </>
  );
}
