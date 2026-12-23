import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { defaultToolId, isDefaultTool } from '../../../lib/runtimeTools';
import { findAgent, useAgent, useAgents, useSetMemberSummary, useUpdateAgentIdentity, type AgentSummary } from '../../../hooks/useAgents';
import { rowOf, useTelegramStatus } from '../../../api/telegram';
import { formFromAgent, ModelFields, AutonomyField, BoardFields, type IdentityForm } from '../../agents/identityFields';
import { AgentPermissionsSection } from '../../agents/AgentPermissionsSection';
import { TelegramMemberSection } from '../../telegram/TelegramMemberSection';
import { SlackMemberSection, useSlackMemberValue } from '../../slack/SlackMemberSection';
import { MarkdownPreview } from '../../core/MarkdownPreview';
import { ModelChip } from '../../settings/window/ModelChip';
import { CHAT_DEFAULT_EFFORT_LEVELS } from '../../../lib/agentSettings';
import { PlaceInTeam } from '../PlaceInTeam';
import { TeamApproval } from '../TeamApproval';
import { pendingApprovals } from '../teamModel';
import { profileSections, sectionFields } from '../teamWindowModel';
import { sameTarget } from '../teamDrafts';
import { memberNameParts } from '../../sleepy/super/MemberPanel';
import { FieldSection, type FieldSectionName } from './FieldSection';
import { MarkdownEditor } from './MarkdownEditor';
import { firstLine, mdHeadings } from './profileModel';

/** The server's own limit on a member's one line (SUMMARY_MAX_CHARS in src/lib/agents/member-oneline.ts). */
const SUMMARY_MAX = 200;
import { useEdit } from './windowEdit';
import { useMemberPhoto } from './MemberPhoto';
import { AgentAvatar } from '../../agents/AgentAvatar';
import { LearningSection, ModelView, modelForm, toDraft } from './MemberProfile';

/** A Profile sub-page: one row of the list opened in the panel. */
export type ProfileSub = 'instructions' | 'soul' | 'autonomy' | 'learning' | 'place' | 'telegram' | 'slack' | 'permissions';

/** The edit section each sub-page holds (an open form elsewhere lands on its page). */
export const SUB_OF_SECTION: Partial<Record<FieldSectionName, ProfileSub>> = {
  instructions: 'instructions', soul: 'soul', model: 'autonomy', permissions: 'permissions',
};

/**
 * The member's Profile (plan uye-profil A, item 4): Model (the composer's own picker behind a
 * chip), About (its one line), then two short grouped lists, label left and value right, each row
 * opening its sub-page in the panel; Delete apart at the bottom.
 */
export function ProfileBody({ agent, place, pending, onSelect, onDelete, onToast }: {
  agent: AgentSummary;
  place: 'project' | 'global';
  pending: ReturnType<typeof pendingApprovals>;
  onSelect?(slug: string): void;
  onDelete(): void;
  onToast(msg: string): void;
}) {
  const { t } = useI18n();
  const edit = useEdit();
  const slug = agent.slug;
  const readOnly = agent.readOnly === true;
  const global = agent.scope === 'global';
  const name = memberNameParts(agent.title, slug).name;
  const detail = useAgent(slug, { fresh: true });
  const ready = detail.isFetchedAfterMount && !detail.isFetching && !!detail.data;
  const form: IdentityForm | null = useMemo(
    () => (ready && detail.data ? formFromAgent(detail.data.agent, detail.data.prompt, detail.data.learning, detail.data.soul) : null),
    [ready, detail.data],
  );
  const refetch = useCallback(async () => {
    const r = await detail.refetch();
    return r.data ? formFromAgent(r.data.agent, r.data.prompt, r.data.learning, r.data.soul) : null;
  }, [detail]);
  const sections = profileSections({ pending: pending.length, global, readOnly, place });
  const has = (s: string) => (sections as string[]).includes(s);
  const [sub, setSub] = useState<ProfileSub | null>(null);
  const top = useRef<HTMLDivElement | null>(null);

  // A form opened from elsewhere (a link, a kept draft) lands on its own page.
  const editing = edit.editing?.target;
  useEffect(() => {
    if (!editing || editing.slug !== slug) return;
    const to = SUB_OF_SECTION[editing.section as FieldSectionName];
    if (to) setSub(to);
  }, [editing?.slug, editing?.section]); // eslint-disable-line react-hooks/exhaustive-deps -- by value
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'nearest' }); }, [sub]);

  const common = { slug, form, readOnly, refetch, onToast };
  if (sub) {
    return (
      <div ref={top}>
        <SubPage sub={sub} agent={agent} name={name} common={common} detail={detail.data ?? null}
          onBack={() => { if (edit.editing && edit.editing.target.slug === slug) edit.finish(); setSub(null); }}
          onSelect={onSelect} />
      </div>
    );
  }
  const prompt = form?.prompt ?? '';
  const heads = mdHeadings(prompt).length;
  return (
    <div className="mpg" ref={top} data-testid="member-profile-list">
      {has('approval') && <div className="tw-sect tw-sect--approval" data-section="approval"><TeamApproval agentTitle={agent.title} pending={pending} onToast={onToast} /></div>}
      {readOnly && <p className="tw-note mp-line" data-read-only>{t('aiteam.window.readOnlyLine').replace('{owner}', agent.ownerLabel ?? t('aiteam.window.teammate'))}</p>}
      {detail.error && <p className="tw-error" role="alert">{t('agents.page.loadFailed')}</p>}

      <section className="mpg-sec" data-section="model">
        <h3 className="mpg-h">{t('memberProfile.model')}</h3>
        <MemberModelChip agent={agent} name={name} readOnly={readOnly} onToast={onToast} />
        <p className="mpg-hint">{t('memberProfile.modelHint').replace('{name}', name)}</p>
      </section>

      <PhotoSection agent={agent} name={name} readOnly={readOnly} />

      <AboutSection agent={agent} name={name} readOnly={readOnly} onToast={onToast} />

      <section className="mpg-sec" data-section="how">
        <h3 className="mpg-h">{t('memberProfile.how')}</h3>
        <div className="mpg-grp">
          <Row k={t('aiteam.window.sectionName.instructions')} v={form ? (heads > 0 ? t('memberProfile.sectionsN').replace('{n}', String(heads)) : t('memberProfile.oneText')) : ''}
            onOpen={() => setSub('instructions')} id="instructions" />
          <Row k={t('memberProfile.personality')} v={agent.soulExcerpt ? firstLine(agent.soulExcerpt) : t('memberProfile.none')} onOpen={() => setSub('soul')} id="soul" />
          <Row k={t('memberProfile.autonomy')} v={t(agent.autonomy === 'free' ? 'aiteam.window.autonomy.free' : 'aiteam.window.autonomy.balanced')} onOpen={() => setSub('autonomy')} id="autonomy" />
          <Row k={t('memberProfile.learns')} v={detail.data ? t(detail.data.learning ? 'memberProfile.on' : 'memberProfile.off') : ''} onOpen={() => setSub('learning')} id="learning" />
        </div>
      </section>

      <section className="mpg-sec" data-section="reach">
        <h3 className="mpg-h">{t('memberProfile.reach')}</h3>
        <div className="mpg-grp">
          {has('place') && <PlaceRow agent={agent} onOpen={() => setSub('place')} />}
          {has('telegram') && <TelegramRow slug={slug} onOpen={() => setSub('telegram')} />}
          {has('telegram') && <SlackRow slug={slug} onOpen={() => setSub('slack')} />}
          {has('permissions') && <Row k={t('memberProfile.boardAndPermissions')} v={agent.whiteboard ?? ''} onOpen={() => setSub('permissions')} id="permissions" />}
        </div>
        {has('projectLine') && <p className="mpg-hint" data-section="project-line" data-testid="member-profile-project-line">{t('aiteam.profile.projectLine')}</p>}
      </section>

      {has('delete') && (
        <div className="mpg-grp mpg-grp--danger" data-section="delete">
          <button type="button" className="mpg-li mpg-li--danger" onClick={onDelete} data-testid="tw-delete">
            <span className="mpg-k">{t('memberProfile.delete').replace('{name}', name)}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function Row({ k, v, onOpen, id }: { k: string; v: string; onOpen(): void; id: string }) {
  return (
    <button type="button" className="mpg-li" onClick={onOpen} data-row={id} data-testid={`mp-row-${id}`}>
      <span className="mpg-k">{k}</span>
      {v && <span className="mpg-v" title={v}>{v}</span>}
      <span className="mpg-chev" aria-hidden="true">›</span>
    </button>
  );
}

function PlaceRow({ agent, onOpen }: { agent: AgentSummary; onOpen(): void }) {
  const { t } = useI18n();
  const agents = useAgents().data;
  const boss = agent.reportsTo ? findAgent(agents, agent.reportsTo) : null;
  const v = agent.reportsTo
    ? t('memberProfile.reportsTo').replace('{name}', boss ? memberNameParts(boss.title, boss.slug).name : agent.reportsTo)
    : t('memberProfile.reportsToYou');
  return <Row k={t('aiteam.window.sectionName.place')} v={v} onOpen={onOpen} id="place" />;
}

function TelegramRow({ slug, onOpen }: { slug: string; onOpen(): void }) {
  const { t } = useI18n();
  const status = useTelegramStatus();
  const row = rowOf(status.data, slug);
  const v = status.data ? t(row?.state === 'active' ? 'memberProfile.connected' : 'memberProfile.notConnected') : '';
  return <Row k={t('aiteam.window.sectionName.telegram')} v={v} onOpen={onOpen} id="telegram" />;
}

/** The member's own Slack app (slack-uye-botlari): shown wherever its Telegram row is. */
function SlackRow({ slug, onOpen }: { slug: string; onOpen(): void }) {
  const { t } = useI18n();
  return <Row k={t('slack.member.title')} v={useSlackMemberValue(slug)} onOpen={onOpen} id="slack" />;
}

/** The member's model: the chat composer's own picker behind a chip, saved at once. */
function MemberModelChip({ agent, name, readOnly, onToast }: { agent: AgentSummary; name: string; readOnly: boolean; onToast(msg: string): void }) {
  const { t } = useI18n();
  const update = useUpdateAgentIdentity();
  // The member's stored tool; none (or the default one) reads as the default tool's wire id.
  const tool = agent.tool && !isDefaultTool(agent.tool) ? agent.tool : defaultToolId();
  const write = (patch: Record<string, string>) => {
    update.mutate({ slug: agent.slug, patch }, {
      onSuccess: () => onToast(t('agents.identity.saved').replace('{name}', name)),
      onError: (e) => onToast((e as Error).message),
    });
  };
  return (
    <ModelChip value={{ tool, model: agent.model ?? '', effort: agent.effort ?? '' }}
      surface="chat"
      openRouter="pick"
      // The levels a member's file stores (the server refuses any other).
      target={{ keeps: CHAT_DEFAULT_EFFORT_LEVELS }}
      fallback={{ model: '', effort: '', text: t('agents.profile.modelDefault') }}
      label={t('memberProfile.modelOf').replace('{name}', name)}
      head={t('memberProfile.modelHead').replace('{name}', name)}
      disabled={readOnly || update.isPending || agent.implicit} why={readOnly ? t('aiteam.window.readOnlyLine').replace('{owner}', agent.ownerLabel ?? t('aiteam.window.teammate')) : undefined}
      testId="mp-model-chip" className="mpg-chip"
      onPick={(nextTool, model) => write(nextTool === tool ? { model } : { tool: nextTool, model })}
      onEffort={(effort) => write({ effort })} />
  );
}

/** "Photo": the face and the two doors, change and remove (the head's camera button opens the same ones). */
function PhotoSection({ agent, name, readOnly }: { agent: AgentSummary; name: string; readOnly: boolean }) {
  const { t } = useI18n();
  const photo = useMemberPhoto(agent);
  return (
    <section className="mpg-sec" data-section="photo">
      <h3 className="mpg-h">{t('agents.identity.photo')}</h3>
      <div className="mpg-grp">
        <button type="button" className="mpg-li" disabled={readOnly || photo.busy} onClick={photo.pick} data-testid="mp-photo-change">
          <AgentAvatar of="agent" slug={agent.slug} title={name} hasPhoto={agent.hasPhoto} size={28} face={agent.face} />
          <span className="mpg-k">{t('agents.profile.changePhoto')}</span>
        </button>
        {agent.hasPhoto && (
          <button type="button" className="mpg-li mpg-li--danger" disabled={readOnly || photo.busy} onClick={photo.remove} data-testid="mp-photo-remove">
            <span className="mpg-k">{t('memberProfile.photoRemove')}</span>
          </button>
        )}
      </div>
      {photo.error && <p className="tw-error" role="alert">{photo.error}</p>}
      {photo.input}
    </section>
  );
}

/** "About": its one line, written by him (never the raw prompt), edited in place. */
function AboutSection({ agent, name, readOnly, onToast }: { agent: AgentSummary; name: string; readOnly: boolean; onToast(msg: string): void }) {
  const { t } = useI18n();
  const set = useSetMemberSummary();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const summary = (agent.summary ?? '').trim();
  const save = () => {
    if (text === null) return;
    setError(null);
    set.mutate({ slug: agent.slug, summary: text.trim() || null }, {
      onSuccess: () => { setText(null); onToast(t('agents.identity.saved').replace('{name}', name)); },
      onError: (e) => setError((e as Error).message),
    });
  };
  return (
    <section className="mpg-sec" data-section="about">
      <div className="mpg-sh">
        <h3 className="mpg-h">{t('memberProfile.about')}</h3>
        {!readOnly && text === null && summary && <button type="button" className="mpg-a" data-testid="mp-about-edit" onClick={() => setText(summary)}>{t('aiteam.window.edit')}</button>}
      </div>
      {text === null ? (
        summary ? <p className="mpg-about" data-testid="mp-about">{summary}</p>
          : readOnly ? <p className="mpg-hint">{t('memberProfile.none')}</p>
            : <button type="button" className="mpg-add" data-testid="mp-about-add" onClick={() => setText('')}>{t('memberProfile.aboutAdd').replace('{name}', name)}</button>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); save(); }}>
          <textarea className="ml-edit" rows={3} maxLength={SUMMARY_MAX} autoFocus value={text} data-testid="mp-about-input"
            aria-label={t('memberProfile.about')} placeholder={t('memberProfile.aboutPlaceholder').replace('{name}', name)}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setText(null); } }} />
          <div className="tw-btns">
            <span className="tw-sp" />
            <button type="button" className="tw-btn" onClick={() => setText(null)}>{t('agents.identity.cancel')}</button>
            <button type="submit" className="tw-btn tw-btn--primary" disabled={set.isPending || text.trim() === summary} data-testid="mp-about-save">{t('agents.identity.save')}</button>
          </div>
          {error && <p className="tw-error" role="alert">{error}</p>}
        </form>
      )}
    </section>
  );
}

type Common = { slug: string; form: IdentityForm | null; readOnly: boolean; refetch(): Promise<IdentityForm | null>; onToast(msg: string): void };

const SUB_TITLE: Record<ProfileSub, string> = {
  instructions: 'aiteam.window.sectionName.instructions',
  soul: 'memberProfile.personality',
  autonomy: 'memberProfile.autonomy',
  learning: 'memberProfile.learns',
  place: 'aiteam.window.sectionName.place',
  telegram: 'aiteam.window.sectionName.telegram',
  slack: 'slack.member.title',
  permissions: 'memberProfile.boardAndPermissions',
};

const SUB_SECTION: Partial<Record<ProfileSub, FieldSectionName>> = { instructions: 'instructions', soul: 'soul', autonomy: 'model' };

function SubPage({ sub, agent, name, common, detail, onBack, onSelect }: {
  sub: ProfileSub;
  agent: AgentSummary;
  name: string;
  common: Common;
  detail: Parameters<typeof LearningSection>[0]['detail'];
  onBack(): void;
  onSelect?(slug: string): void;
}) {
  const { t } = useI18n();
  const edit = useEdit();
  const section = SUB_SECTION[sub];
  const target = section ? { slug: agent.slug, section } : null;
  const open = !!target && !!edit.editing && sameTarget(edit.editing.target, target);
  const canEdit = !!section && !common.readOnly && !open;
  const md = useRef<HTMLDivElement | null>(null);
  const prompt = common.form?.prompt ?? '';
  const heads = mdHeadings(prompt);
  const jump = (i: number) => {
    const el = md.current?.querySelectorAll('h1, h2, h3')[i];
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };
  let body: ReactNode = null;
  switch (sub) {
    case 'instructions':
      body = (
        <FieldSection {...common} section="instructions" title={t(SUB_TITLE[sub])} testid="tw-instructions" headless ownButtons
          view={common.form ? (
            <>
              {heads.length > 1 && (
                <div className="mp-toc" data-testid="mp-toc">
                  {heads.map((h, i) => <button key={`${h}-${i}`} type="button" className="mp-toc-chip" onClick={() => jump(i)}>{h}</button>)}
                </div>
              )}
              <div className="mp-md" ref={md} data-testid="mp-instructions-md"><MarkdownPreview content={prompt} /></div>
              {agent.scope === 'global' && !common.readOnly && <p className="tw-note mp-line" data-global-line>{t('aiteam.profile.globalLine')}</p>}
            </>
          ) : <p className="tw-note">{agent.description || t('agents.page.loading')}</p>}
          editor={(v, set, locked, ctl) => (
            <MarkdownEditor value={String(v.prompt ?? '')} onChange={(prompt) => set({ prompt })} disabled={locked} ctl={ctl}
              label={t('aiteam.window.sectionName.instructions')} section="instructions" />
          )} />
      );
      break;
    case 'soul':
      body = (
        <FieldSection {...common} section="soul" title={t(SUB_TITLE[sub])} lede={t('agents.profile.soulHint')} testid="tw-soul" headless ownButtons
          view={common.form?.soul ? <div className="mp-md"><MarkdownPreview content={common.form.soul} /></div>
            : <p className="tw-empty">{common.form ? t('agents.profile.soulEmpty') : t('agents.page.loading')}</p>}
          editor={(v, set, locked, ctl) => (
            <MarkdownEditor value={String(v.soul ?? '')} onChange={(soul) => set({ soul })} disabled={locked} ctl={ctl} rows={10}
              label={t('memberProfile.personality')} section="soul" />
          )} />
      );
      break;
    case 'autonomy':
      body = (
        <FieldSection {...common} section="model" title={t(SUB_TITLE[sub])} testid="tw-model" headless
          view={<ModelView agent={agent} />}
          editor={(v, set, locked) => (
            <>
              <AutonomyField value={(v.autonomy as IdentityForm['autonomy']) ?? 'balanced'} onChange={(autonomy) => set({ autonomy })} disabled={locked} implicit={agent.implicit} />
              {!isDefaultTool(typeof v.tool === 'string' ? v.tool : '') && <ModelFields form={modelForm(v, common.form)} onChange={(p) => set(toDraft(p))} disabled={locked} />}
            </>
          )} />
      );
      break;
    case 'learning':
      body = <LearningSection slug={agent.slug} readOnly={common.readOnly} detail={detail} onToast={common.onToast} />;
      break;
    case 'place':
      body = <section className="tw-sect" data-section="place"><PlaceInTeam slug={agent.slug} onOpen={(x) => onSelect?.(x)} onToast={common.onToast} /></section>;
      break;
    case 'telegram':
      body = <section className="tw-sect" data-section="telegram"><TelegramMemberSection slug={agent.slug} name={name} /></section>;
      break;
    case 'slack':
      body = <section className="tw-sect" data-section="slack"><SlackMemberSection slug={agent.slug} name={name} /></section>;
      break;
    case 'permissions':
      body = (
        <div className="tw-sect" data-section="permissions">
          <AgentPermissionsSection slug={agent.slug} name={name} />
          <FieldSection {...common} section="permissions" title={t('aiteam.window.homeBoard')} testid="tw-permissions"
            view={<p className="tw-note">{agent.whiteboard ? `${agent.whiteboard}${agent.boardOnly ? ` · ${t('aiteam.window.boardOnly')}` : ''}` : t('agents.profile.noBoard')}</p>}
            editor={(v, set, locked) => (
              <BoardFields form={{ whiteboard: String(v.whiteboard ?? ''), boardOnly: v.boardOnly === true }} onChange={(p) => set(toDraft(p))} disabled={locked} boardQuestionHeld={agent.boardQuestion === true} />
            )} />
        </div>
      );
      break;
    default:
      body = null;
  }
  return (
    <div className="mp-sub" data-testid="mp-sub" data-sub={sub}>
      <div className="mp-subhead">
        <button type="button" className="mp-back" onClick={onBack} data-testid="mp-back">‹ {t('superStage.member.panel.tab.profile')}</button>
        <h3 className="mp-subtitle">{t(SUB_TITLE[sub])}</h3>
        {canEdit ? (
          <button type="button" className="mp-editbtn" disabled={!common.form} data-edit={section}
            onClick={() => target && common.form && edit.startEdit(target, sectionFields(section!, common.form as unknown as Record<string, unknown>))}>
            {t('aiteam.window.edit')}
          </button>
        ) : <span className="mp-editbtn-sp" />}
      </div>
      <div className="mp-subbody">{body}</div>
    </div>
  );
}
