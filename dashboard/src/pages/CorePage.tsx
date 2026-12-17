import { useRef, useState, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../context/VaultContext';
import { useFocusTarget, type FocusTarget } from '../hooks/useFocusTarget';
import { useI18n } from '../context/I18nContext';
import { SqlPreview } from '../components/core/SqlPreview';
import { JsonPreview } from '../components/core/JsonPreview';
import { MarkdownPreview } from '../components/core/MarkdownPreview';
import { useIsMobile } from '../hooks/useIsMobile';
import { useMemoryVersionNumber } from '../memory-v1/version';
import { useRecords, useRules, useStartView } from '../hooks/useMemoryView';
import { StartView } from '../components/memory/StartView';
import { RecordsView } from '../components/memory/RecordsView';
import { RulesView } from '../components/memory/RulesView';
import { IconBack, IconChevron } from '../components/memory/shared';
import '../components/memory/memory.css';
import './CorePage.css';

interface CoreFile {
  filename: string;
  name: string;
  type: string;
}

interface CoreFileDetail {
  filename: string;
  type: string;
  frontmatter?: Record<string, unknown>;
  content?: string;
  sections?: string[];
  sectionContents?: Record<string, string>;
  data?: unknown;
}

/** One roster entry from GET /api/core/people. */
interface PersonSummary {
  slug: string;
  name: string;
  role?: string;
  active: boolean;
  chars: number;
}

interface PeopleList {
  activeSlug: string | null;
  source: string;
  people: PersonSummary[];
  /** Present ONLY when people.json exists but could not be parsed (D17). */
  error?: string;
}

/** GET /api/core/people/:slug — `content` is the RAW file, frontmatter included. */
interface PersonDetail {
  slug: string;
  name: string;
  content: string;
}

/**
 * What the detail pane is showing. A person and a core file can share a name, so
 * selection carries its KIND rather than a bare string.
 */
type Selection = { kind: 'file'; id: string } | { kind: 'person'; id: string } | { kind: 'start' | 'records' | 'rules' };

function hasPreview(filename: string): boolean {
  return filename.endsWith('.sql') || filename.endsWith('.json') || filename.endsWith('.md');
}

/**
 * Split a leading `---` frontmatter block off a raw markdown file so the body
 * can go to MarkdownPreview. The person route serves the WHOLE file (that is
 * what makes the edit round trip lossless), so the preview does the stripping.
 */
function stripFrontmatter(raw: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(raw);
  return match ? raw.slice(match[0].length) : raw;
}

interface CorePageProps {
  focus?: FocusTarget;
}

export function CorePage({ focus }: CorePageProps = {}) {
  const { t } = useI18n();
  const api = useApi();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<Selection | null>(null);
  const [editContent, setEditContent] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [viewTab, setViewTab] = useState<'file' | 'preview'>('preview');
  // The new memory (plan hafiza-v2-arayuz): on a V2 project the page opens on what the agent
  // reads, with Records and Rules above People. A V1 project sends none of these requests.
  const memoryV2 = useMemoryVersionNumber() === 2;
  const phone = useIsMobile();
  const [focusRecord, setFocusRecord] = useState<string | null>(null);
  const startTotal = useStartView('session').data?.total;
  const recordCounts = useRecords().data?.counts;
  const ruleCount = useRules().data?.counts.all;

  // Open the core file the ⌘K palette / Brain map navigated to (e.g. a memory or
  // changelog hit resolves to `2.memory.md` / `CHANGELOG.json`). An empty id is
  // ignored by useFocusTarget, so Core keeps its default first-file selection.
  useFocusTarget(focus, (filename) => {
    setSelected({ kind: 'file', id: filename });
    setIsEditing(false);
    setViewTab('preview');
  });

  const { data: filesData, isLoading, isError, error } = useQuery({
    queryKey: ['core'],
    queryFn: () => api.get<{ files: CoreFile[] }>('/core'),
  });

  // The roster. A vault with no `people/` answers an empty list, so this group
  // simply does not render there — nothing regresses on an un-migrated vault.
  const { data: peopleData } = useQuery({
    queryKey: ['core', 'people'],
    queryFn: () => api.get<PeopleList>('/core/people'),
  });
  const people = peopleData?.people ?? [];

  // Land on the first file instead of an empty pane. `selected` only holds an
  // explicit user choice; until then `active` falls back to the first file.
  const active: Selection | null =
    selected ?? (memoryV2 ? (phone ? null : { kind: 'start' }) : filesData?.files?.[0] ? { kind: 'file', id: filesData.files[0].filename } : null);
  const memoryPane = active && (active.kind === 'start' || active.kind === 'records' || active.kind === 'rules') ? active.kind : null;
  const activeFile = active?.kind === 'file' ? active.id : null;
  const activePerson = active?.kind === 'person' ? active.id : null;

  const { data: fileDetail } = useQuery({
    queryKey: ['core', activeFile],
    queryFn: () => api.get<CoreFileDetail>(`/core/${activeFile}`),
    enabled: !!activeFile,
  });

  const { data: personDetail } = useQuery({
    queryKey: ['core', 'people', activePerson],
    queryFn: () => api.get<PersonDetail>(`/core/people/${activePerson}`),
    enabled: !!activePerson,
  });

  const saveFile = useMutation({
    mutationFn: ({ filename, content }: { filename: string; content: string }) =>
      api.put(`/core/${filename}`, { content }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['core'] });
      setIsEditing(false);
    },
  });

  const savePerson = useMutation({
    mutationFn: ({ slug, content }: { slug: string; content: string }) =>
      api.put(`/core/people/${slug}`, { content }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['core'] });
      setIsEditing(false);
    },
  });

  const isSaving = saveFile.isPending || savePerson.isPending;

  const handleEdit = () => {
    // A person is edited as the RAW file (frontmatter included) — that is what
    // the PUT writes back, so what you see is exactly what is stored.
    const source = activePerson ? personDetail?.content : fileDetail?.content;
    if (source !== undefined) {
      setEditContent(source);
      setIsEditing(true);
    }
  };

  const handleSave = () => {
    if (editContent === null) return;
    if (activePerson) savePerson.mutate({ slug: activePerson, content: editContent });
    else if (activeFile) saveFile.mutate({ filename: activeFile, content: editContent });
  };

  // Stacked (a window of 1024 px or less) the pane sits under the whole list: a pick brings it up
  // to the top of the frame, or the tap would seem to do nothing.
  const detailRef = useRef<HTMLDivElement>(null);
  const select = (next: Selection) => {
    setSelected(next);
    setIsEditing(false);
    setViewTab('preview');
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1024px)').matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    }
  };

  if (isLoading) return <div className="loading">{t('common.loading')}</div>;
  if (isError) return <div className="error-state">Failed to load core files. {error?.message}</div>;

  const files = filesData?.files ?? [];
  const title = activePerson ? `people/${activePerson}.md` : fileDetail?.filename ?? '';
  const canEdit = activePerson ? !!personDetail : fileDetail?.type === 'markdown';
  const hasDetail = activePerson ? !!personDetail : !!fileDetail;

  const renderContent = () => {
    if (activePerson) {
      if (!personDetail) return null;
      return viewTab === 'preview'
        ? <MarkdownPreview content={stripFrontmatter(personDetail.content)} />
        : <pre className="core-viewer-content">{personDetail.content}</pre>;
    }

    if (!activeFile || !fileDetail) return null;

    if (viewTab === 'preview') {
      if (activeFile.endsWith('.sql') && fileDetail.content) {
        return <SqlPreview content={fileDetail.content} />;
      }
      if (activeFile.endsWith('.json') && fileDetail.data) {
        return <JsonPreview data={fileDetail.data} filename={activeFile} />;
      }
      if (activeFile.endsWith('.md') && fileDetail.content) {
        return <MarkdownPreview content={fileDetail.content} frontmatter={fileDetail.frontmatter} />;
      }
    }

    return (
      <pre className="core-viewer-content">
        {fileDetail.content ?? JSON.stringify(fileDetail.data, null, 2)}
      </pre>
    );
  };

  const viewer = (
    <>
      {active && hasDetail && !isEditing && (
        <div className="core-viewer">
          <div className="core-viewer-header">
            <h2 className="core-viewer-title">{title}</h2>
            <div className="core-viewer-actions">
              {(activePerson || (activeFile && hasPreview(activeFile))) && (
                <div className="core-tabs">
                  <button className={`core-tab ${viewTab === 'file' ? 'core-tab--active' : ''}`} onClick={() => setViewTab('file')}>File</button>
                  <button className={`core-tab ${viewTab === 'preview' ? 'core-tab--active' : ''}`} onClick={() => setViewTab('preview')}>Preview</button>
                </div>
              )}
              {canEdit && <button className="btn btn--ghost" onClick={handleEdit}>Edit</button>}
            </div>
          </div>
          {renderContent()}
        </div>
      )}
      {active && isEditing && (
        <div className="core-editor">
          <div className="core-editor-header">
            <h2 className="core-viewer-title">Editing: {title}</h2>
            <div className="core-editor-actions">
              <button className="btn btn--ghost" onClick={() => setIsEditing(false)}>Cancel</button>
              <button className="btn btn--primary" onClick={handleSave} disabled={isSaving}>{isSaving ? 'Saving...' : 'Save'}</button>
            </div>
          </div>
          <div className="core-editor-split">
            <textarea className="core-editor-textarea" value={editContent ?? ''} onChange={e => setEditContent(e.target.value)} />
            <pre className="core-editor-preview">{editContent}</pre>
          </div>
        </div>
      )}
    </>
  );

  if (memoryV2) {
    const openRecord = (id: string) => { setFocusRecord(id); select({ kind: 'records' }); };
    const waiting = recordCounts?.waiting ?? 0;
    const recordsMeta = recordCounts ? <>{waiting > 0 && <><span className="mv-dot" />{waiting} waiting · </>}{recordCounts.all}</> : null;
    const isOn = (kind: string, id?: string) => active?.kind === kind && (id === undefined || ('id' in active && active.id === id));

    if (phone) {
      const back = () => { setSelected(null); setIsEditing(false); };
      if (memoryPane === 'start') {
        return (
          <div className="core-page mv-phone">
            <div className="mv-pnav"><button type="button" className="mv-ic" aria-label="Back" onClick={back}><IconBack /></button><h2>What the agent reads</h2><span style={{ width: 44 }} /></div>
            <StartView phone onRecord={openRecord} />
          </div>
        );
      }
      if (memoryPane === 'records') return <div className="core-page"><RecordsView phone onBack={back} focusId={focusRecord} onFocused={() => setFocusRecord(null)} /></div>;
      if (memoryPane === 'rules') return <div className="core-page"><RulesView phone onBack={back} /></div>;
      if (active) {
        return (
          <div className="core-page mv-phone">
            <div className="mv-pnav"><button type="button" className="mv-ic" aria-label="Back" onClick={back}><IconBack /></button><h2>{activePerson ? people.find((p) => p.slug === activePerson)?.name ?? 'Person' : files.find((f) => f.filename === activeFile)?.name ?? 'Core'}</h2><span style={{ width: 44 }} /></div>
            <div className="core-detail">{viewer}</div>
          </div>
        );
      }
      const row = (key: string, label: string, meta: ReactNode, onClick: () => void) => (
        <button key={key} type="button" className="mv-prow" onClick={onClick}>
          <span>{label}</span><span className="mv-m">{meta}<IconChevron /></span>
        </button>
      );
      return (
        <div className="core-page mv-phone" data-testid="core-phone-home">
          <div className="mv-pcap">The agent's start</div>
          <div className="mv-pgroup">{row('start', 'What the agent reads', startTotal !== undefined ? `${startTotal.toLocaleString('en-US')} tok` : null, () => select({ kind: 'start' }))}</div>
          <div className="mv-pcap">Memory</div>
          <div className="mv-pgroup">
            {row('records', 'Records', recordsMeta, () => select({ kind: 'records' }))}
            {row('rules', 'Rules', ruleCount ?? null, () => select({ kind: 'rules' }))}
          </div>
          {people.length > 0 && <>
            <div className="mv-pcap">People</div>
            <div className="mv-pgroup">{people.map((p) => row(p.slug, p.name, p.active ? <><span className="mv-dot" style={{ background: 'var(--color-text-secondary)' }} />active</> : p.role ?? null, () => select({ kind: 'person', id: p.slug })))}</div>
          </>}
          <div className="mv-pcap">Core files</div>
          <div className="mv-pgroup">{files.map((f) => row(f.filename, f.name, null, () => select({ kind: 'file', id: f.filename })))}</div>
        </div>
      );
    }

    return (
      <div className="core-page">
        {/* The shell's page bar already titles the page "Core": the page adds only its line. */}
        <p className="mv-lede">What every agent knows before its first word, and the records it is built from.</p>
        <div className="core-layout">
          <div className="core-list">
            <div className="core-list-group">The agent's start</div>
            <button className={`core-list-item ${isOn('start') ? 'core-list-item--active' : ''}`} onClick={() => select({ kind: 'start' })} data-testid="core-entry-start">
              <span className="core-list-name">What the agent reads</span>
              {startTotal !== undefined && <span className="mv-meta">{startTotal.toLocaleString('en-US')} tok</span>}
            </button>
            <div className="core-list-group">Memory</div>
            <button className={`core-list-item ${isOn('records') ? 'core-list-item--active' : ''}`} onClick={() => select({ kind: 'records' })} data-testid="core-entry-records">
              <span className="core-list-name">Records</span>
              <span className="mv-meta">{recordsMeta}</span>
            </button>
            <button className={`core-list-item ${isOn('rules') ? 'core-list-item--active' : ''}`} onClick={() => select({ kind: 'rules' })} data-testid="core-entry-rules">
              <span className="core-list-name">Rules</span>
              <span className="mv-meta">{ruleCount ?? ''}</span>
            </button>
            {people.length > 0 && (
              <>
                <div className="core-list-group">People</div>
                {people.map((person) => (
                  <button key={person.slug} className={`core-list-item ${isOn('person', person.slug) ? 'core-list-item--active' : ''}`} onClick={() => select({ kind: 'person', id: person.slug })}>
                    <span className="core-list-name">{person.name}</span>
                    <span className="core-list-meta">
                      {person.role && <span className="core-list-type">{person.role}</span>}
                      {person.active && <span className="core-person-badge">● active</span>}
                    </span>
                  </button>
                ))}
              </>
            )}
            {peopleData?.error && (
              <div className="core-list-note" title={peopleData.error}>Roster unreadable — run <code>dreamcontext doctor</code>.</div>
            )}
            <div className="core-list-group">Core Files</div>
            {files.map((file) => (
              <button key={file.filename} className={`core-list-item ${isOn('file', file.filename) ? 'core-list-item--active' : ''}`} onClick={() => select({ kind: 'file', id: file.filename })}>
                <span className="core-list-name">{file.name}</span>
                <span className="core-list-type">{file.type}</span>
              </button>
            ))}
          </div>
          <div ref={detailRef} className={`core-detail${memoryPane ? ' core-detail--mv' : ''}`}>
            {memoryPane === 'start' && <StartView onRecord={openRecord} />}
            {memoryPane === 'records' && <RecordsView focusId={focusRecord} onFocused={() => setFocusRecord(null)} />}
            {memoryPane === 'rules' && <RulesView />}
            {!memoryPane && viewer}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="core-page">
      <div className="core-layout">
        <div className="core-list">
          {/* People sit ABOVE Core Files: a constitution answers "who is at the
              keyboard", which frames everything below it. The group headers only
              appear once there IS a roster, so a vault without `people/` looks
              exactly as it did before. */}
          {people.length > 0 && (
            <>
              <div className="core-list-group">People</div>
              {people.map((person) => (
                <button
                  key={person.slug}
                  className={`core-list-item ${activePerson === person.slug ? 'core-list-item--active' : ''}`}
                  onClick={() => select({ kind: 'person', id: person.slug })}
                >
                  <span className="core-list-name">{person.name}</span>
                  <span className="core-list-meta">
                    {person.role && <span className="core-list-type">{person.role}</span>}
                    {person.active && <span className="core-person-badge">● active</span>}
                  </span>
                </button>
              ))}
              <div className="core-list-group">Core Files</div>
            </>
          )}
          {peopleData?.error && (
            <div className="core-list-note" title={peopleData.error}>
              Roster unreadable — run <code>dreamcontext doctor</code>.
            </div>
          )}
          {files.map((file, index) => (
            <button
              key={file.filename}
              className={`core-list-item ${activeFile === file.filename ? 'core-list-item--active' : ''} animate-stagger animate-stagger-${Math.min(index + 1, 8)}`}
              onClick={() => select({ kind: 'file', id: file.filename })}
            >
              <span className="core-list-name">{file.name}</span>
              <span className="core-list-type">{file.type}</span>
            </button>
          ))}
        </div>

        <div className="core-detail">
          {!active && (
            <div className="core-empty">Select a file to view.</div>
          )}
          {viewer}
        </div>
      </div>
    </div>
  );
}
