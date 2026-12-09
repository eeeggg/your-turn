import { cjk } from '@streamdown/cjk';
import { math } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import {
  createContext,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import {
  defaultComponents,
  defaultRemarkPlugins,
  Streamdown,
  type Components,
  type ExtraProps,
  type MermaidOptions
} from 'streamdown';
import { ChildTranscriptContext, useDispatch, useSelector } from '@/webview/views/StoreContext';
import { CopiedIcon, useCopy } from '@/webview/views/elements/Copy';
import '@/webview/views/katex.scss';

const DefaultLink = defaultComponents.a;

// Its modal opens links with `window.open`, which a webview ignores; a plain link's click goes to VS Code, which opens it.
const linkSafety = { enabled: false };
const components: Components = { a: Link, img: MarkdownImage };
// Its type allows an explicit `undefined`, which Streamdown's type rejects; KaTeX's stylesheet is imported above instead.
const { getStyles: _, ...mathPlugin } = math;
const plugins = { cjk, math: mathPlugin, mermaid };
const defaultAppearance = { plugins, options: {} as MermaidOptions };
const MermaidAppearanceContext = createContext(defaultAppearance);
const remarkPlugins = [...Object.values(defaultRemarkPlugins), transcriptResources];
// A transport through Markdown's URL sanitization, never a browser image source.
const imageSourcePrefix = 'https://markdown-image.invalid/';
// Keep authored HTTPS links out of the file-link transport.
const fileLinkPrefix = `https://transcript-file.invalid/${crypto.getRandomValues(new Uint32Array(4)).join('-')}/`;

interface MarkdownNode {
  type: string;
  alt?: string | null;
  url?: string;
  identifier?: string;
  title?: string | null;
  children?: MarkdownNode[];
}

/** Preserve candidates before sanitization. The extension host validates them on activation. */
function isFileLinkCandidate(destination: string): boolean {
  return destination.length > 0 && !/^[#?]|^\/\/|[\x00-\x1f\x7f]/.test(destination)
    && (/^file:|^[a-z]:[\\/]/i.test(destination) || !/^[a-z][a-z\d+.-]*:/i.test(destination));
}

function transcriptResources() {
  return function replaceResources(node: MarkdownNode): void {
    const definitions = new Map<string, MarkdownNode>();
    const collect = (current: MarkdownNode): void => {
      if (current.type === 'definition' && current.identifier && current.url && !definitions.has(current.identifier)) {
        definitions.set(current.identifier, current);
      }
      current.children?.forEach(collect);
    };
    collect(node);
    replace(node);
    function replace(node: MarkdownNode): void {
      if (!node.children) { return; }
      node.children = node.children.map((child) => {
        const definition = definitions.get(child.identifier ?? '');
        const source = child.url ?? definition?.url;
        replace(child);
        if ((child.type === 'link' || child.type === 'linkReference') && source && isFileLinkCandidate(source)) {
          return { ...child, type: 'link', title: child.title ?? definition?.title ?? null, url: `${fileLinkPrefix}${encodeURIComponent(source)}` };
        }
        if (child.type === 'image' || child.type === 'imageReference') {
          if (source && !/^http:|^(?!data:|https:|file:)[a-z][a-z\d+.-]*:/i.test(source)) {
            return { ...child, type: 'image', url: `${imageSourcePrefix}${encodeURIComponent(source)}` };
          }
          const explanation = source && /^http:/i.test(source) ? ': HTTP images are blocked; HTTPS is required' : ': unsupported image source';
          return { type: 'text', value: `${child.alt ? `${child.alt} — image not displayed` : 'Image not displayed'}${explanation}` };
        }
        return child;
      });
    }
  };
}

let mermaidAppearance = defaultAppearance;

function readMermaidAppearance() {
  const { classList } = document.body;
  const theme = classList.contains('vscode-dark') || (classList.contains('vscode-high-contrast')
    && !classList.contains('vscode-high-contrast-light')) ? 'dark' : 'default';
  const { fontFamily, fontSize } = getComputedStyle(document.body);
  const previous = mermaidAppearance.options.config;
  if (previous?.theme !== theme || previous.fontFamily !== fontFamily || previous.themeVariables?.['fontSize'] !== fontSize) {
    // Streamdown compares plugin identity, but not the Mermaid options, when memoizing Markdown.
    mermaidAppearance = { plugins: { ...plugins }, options: { config: { theme, fontFamily, themeVariables: { fontSize } } } };
  }
  return mermaidAppearance;
}

function observeMermaidAppearance(changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  observer.observe(document.body, { attributeFilter: ['class'] });
  observer.observe(document.documentElement, { attributeFilter: ['style'] });
  return () => observer.disconnect();
}

export function MermaidAppearance({ children }: { children: ReactNode }) {
  const appearance = useSyncExternalStore(observeMermaidAppearance, readMermaidAppearance);
  return <MermaidAppearanceContext value={appearance}>{children}</MermaidAppearanceContext>;
}

/** An agent message's markdown, rendered again as it streams. */
export function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
  const { plugins, options } = use(MermaidAppearanceContext);
  return (
    <Streamdown isAnimating={streaming} linkSafety={linkSafety} components={components} remarkPlugins={remarkPlugins}
      plugins={plugins} mermaid={options}>
      {text}
    </Streamdown>
  );
}

let nextOccurrence = 1;

function MarkdownImage({ alt, src }: ComponentProps<'img'> & ExtraProps) {
  const child = use(ChildTranscriptContext);
  const owner = useSelector((state) => {
    const target = state.transcript.projection?.target;
    return JSON.stringify([target?.configuredName, target?.sessionId, target?.generation, state.transcript.markdownImageEpoch]);
  });
  let source: string | null = null;
  if (typeof src === 'string' && src.startsWith(imageSourcePrefix)) {
    try {
      const decoded = decodeURIComponent(src.slice(imageSourcePrefix.length));
      source = decoded;
    } catch { /* An agent can supply malformed URLs in raw HTML. */ }
  }
  return source && !child ? <ValidatedImage key={owner} source={source} alt={alt ?? ''} />
    : <span>{alt ? `${alt} — image not displayed` : 'Image not displayed'}</span>;
}

function ValidatedImage({ source, alt }: { source: string; alt: string }) {
  const dispatch = useDispatch();
  const [image, setImage] = useState(() => ({ source, occurrence: nextOccurrence++, failed: false }));
  if (image.source !== source) { setImage({ source, occurrence: nextOccurrence++, failed: false }); }
  const { occurrence, failed } = image;
  const presentation = useSelector((state) => state.transcript.markdownImages.get(occurrence)?.presentation);
  const origin = useSelector((state) => state.transcript.markdownOrigin);

  useEffect(() => {
    dispatch({ type: 'markdownImageMounted', occurrence, source });
    return () => dispatch({ type: 'markdownImageUnmounted', occurrence });
  }, [dispatch, occurrence, source]);

  return presentation?.src && !failed
    ? <img src={presentation.src} alt={alt} className="h-auto w-auto max-h-96 max-w-full object-contain" onError={() => setImage({ ...image, failed: true })} />
    : <span>
      <span role="img" aria-label={alt || 'Image from agent'}>{alt ? `${alt} — ` : ''}{presentation?.status === 'loading' ? 'Loading image' : 'Image not displayed'}{failed
        ? ': browser could not render it' : presentation?.fallback ? `: ${presentation.fallback}` : ''}</span>
      {presentation?.status === 'consent' && <span className="block break-all text-sm">
        <strong>{new URL(source).hostname}</strong> — {source}<br />
        Loading contacts an external server from the {origin ?? 'extension host (location unknown)'}. The destination may redirect.
      </span>}
      {(presentation?.status === 'consent' || presentation?.status === 'retry') && <button type="button" className="cursor-pointer rounded-sm text-link focus-visible:outline-1 focus-visible:outline-ring" onClick={() => dispatch({ type: 'markdownImageLoad', occurrence })}>
        {presentation.status === 'consent' ? 'Load image' : 'Retry'}
      </button>}
    </span>;
}

function Link(props: ComponentProps<'a'> & ExtraProps) {
  const child = use(ChildTranscriptContext);
  const { href, className } = props;
  const dispatch = useDispatch();
  const target = useSelector((state) => state.transcript.projection?.target);
  if (href?.startsWith(fileLinkPrefix)) {
    let destination: string;
    try { destination = decodeURIComponent(href.slice(fileLinkPrefix.length)); }
    catch { return <span>{props.children}</span>; }
    return !child && target && isFileLinkCandidate(destination)
      ? <button type="button" role="link" title={props.title ?? destination} className={`cursor-pointer rounded-sm text-link underline focus-visible:outline-1 focus-visible:outline-ring ${className ?? ''}`}
          onClick={() => dispatch({ type: 'transcriptFileClicked', target, destination })}>{props.children}</button>
      : <span>{props.children}</span>;
  }
  return (
    <>
      <DefaultLink {...props} className={`text-link ${className ?? ''}`} />
      {href !== undefined && copyable(href) && <CopyLinkButton href={href} />}
    </>
  );
}

/** A web or mail link; not one still being written, which `streamdown` gives a placeholder URL. */
function copyable(href: string): boolean {
  return URL.canParse(href) && ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol);
}

function CopyLinkButton({ href }: { href: string }) {
  const { copied, announcement, copy } = useCopy();
  return (
    <>
      <button
        type="button"
        aria-label="Copy link"
        title="Copy link"
        className="ml-0.5 inline-flex cursor-pointer rounded-sm align-middle text-muted-foreground hover:text-foreground focus-visible:outline-1 focus-visible:outline-ring"
        onClick={() => void copy(href, 'Copied link', 'Could not copy link')}
      >
        <CopiedIcon copied={copied} size={12} />
      </button>
      {/* Outside the message, whose text Copy message reads. */}
      {createPortal(<span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>, document.body)}
    </>
  );
}
