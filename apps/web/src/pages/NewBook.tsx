import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronDown, Loader2, RotateCcw, Settings, Sparkles, Trash2, Users,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type {
  BookDetail, Canon, Platform, WritingProfileOptions, WritingProfileSelection,
} from '../lib/types';
import { cn, formatWords } from '../lib/format';
import { CUSTOM_GENRE, genreEngineLabel, genreHint, genreOptions } from '../lib/genres';
import { DEFAULT_STYLE_PRESET, STYLE_PRESET_OPTIONS } from '../lib/stylePresets';
import { CanonPreview } from '../components/book/CanonPreview';
import { CastEditor } from '../components/book/CastEditor';
import { useAuth } from '../hooks/useAuth';
import { useJobStream } from '../hooks/useJobStream';
import {
  BOOK_LIMITS, DEFAULT_BOOK_FORM, clampNumber, effectiveVolumeSize, hasBookFormErrors,
  totalVolumes, validateBookForm, type BookForm, type BookFormErrors,
} from '../lib/newBookValidation';
import { clearDraft, loadDraft, newClientToken, saveDraft } from '../lib/newBookDraft';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';

const PLATFORMS: Array<{ id: Platform; name: string; hint: string }> = [
  { id: 'fanqie', name: '番茄小说', hint: '男频 · 快节奏 · 强钩子' },
  { id: 'qimao', name: '七猫小说', hint: '女频 · 情绪浓度 · CP 线' },
  { id: 'qidian', name: '起点中文网', hint: '设定自洽 · 长线铺垫' },
  { id: 'generic', name: '不指定', hint: '通用口径，先跑通再调' },
];

const PRESETS = [
  { name: '小样试水', chapters: 20, volumeSize: 5, words: 2000 },
  { name: '标准连载', chapters: 600, volumeSize: 20, words: 2200 },
  { name: '长篇连载', chapters: 1000, volumeSize: 25, words: 2300 },
];

/** 失败码 → 作者能直接执行的下一步，避免把上游报文原样丢给用户。 */
const FAILURE_HINT: Record<string, string> = {
  llm_auth: 'API Key 无效或已失效，请到设置页重新绑定后再试。',
  llm_rate_limit: '模型额度不足或触发限流，稍后重试，或检查账户余额。',
  llm_timeout: '模型响应超时，网络恢复后可以直接重试。',
  llm_upstream: '模型服务暂时不可用，请稍后重试。',
  llm_empty: '模型这次没有返回内容，重试通常可以解决。',
  llm_budget: '当前模型把预算用在思考上，没有产出内容；系统会自动关闭 DeepSeek Flash 的思考模式。仍失败请到设置改用 deepseek-chat 后重试。',
  llm_truncated: '模型输出被截断，请重试或换用输出上限更高的模型。',
  canon_invalid: '模型给出的设定结构不完整，重试或补充核心设定后再生成。',
  moderation_blocked: '内容未通过安全审核，请修改主题、核心设定或蓝图后重试。',
  book_missing: '这本书已被删除，请重新创建。',
  interrupted: '服务重启导致任务中断，可以直接重试。',
  llm_unknown: '生成失败了，可以重试，或返回修改后重新生成。',
};

type Phase = 'form' | 'creating' | 'canonRunning' | 'canonPreview' | 'canonFailed';

function guessPrimaryGenre(genre: string): string {
  if (/系统流|签到|任务面板|金手指/.test(genre)) return 'system';
  if (/玄幻|奇幻|仙侠|修真|修仙|武侠|异能|魔法|末世|星际|科幻/.test(genre)) return 'fantasy';
  if (/悬疑|推理|刑侦|探案|惊悚|诡秘/.test(genre)) return 'mystery';
  if (/古代|古言|宫斗|宅斗|权谋/.test(genre)) return 'ancient_romance';
  if (/言情|甜宠|暗恋|追妻|虐恋|婚恋|女频/.test(genre)) return 'romance';
  if (/历史|军事|战争/.test(genre)) return 'historical';
  if (/游戏|电竞|竞技/.test(genre)) return 'game';
  if (/现实|家庭|生活|成长/.test(genre)) return 'real_life';
  return 'urban';
}

function formOf(book: BookDetail): BookForm {
  return {
    title: book.title,
    genre: book.genre,
    platform: book.platform,
    topic: book.topic,
    coreSetting: book.coreSetting,
    totalChapters: book.totalChapters,
    volumeSize: book.volumeSize,
    wordsPerChapter: book.wordsPerChapter,
    stylePreset: book.stylePreset ?? DEFAULT_STYLE_PRESET,
  };
}

function messageOf(error: unknown, fallback = '生成失败，请稍后重试'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function NewBook() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, refresh } = useAuth();

  const [form, setForm] = useState<BookForm>(DEFAULT_BOOK_FORM);
  const [errors, setErrors] = useState<BookFormErrors>({});
  const [phase, setPhase] = useState<Phase>('form');
  const [step, setStep] = useState(1);
  const [bookId, setBookId] = useState('');
  const [jobId, setJobId] = useState('');
  const [clientToken, setClientToken] = useState(() => newClientToken());
  const [canon, setCanon] = useState<Canon | null>(null);
  const [failure, setFailure] = useState<{ code: string | null; message: string } | null>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'leave' | 'delete' | null>(null);
  /** 题材下拉切到自定义输入 */
  const [customGenre, setCustomGenre] = useState(false);
  /** 设定卡人工编辑：草稿副本 + 展开态 + 保存态（生成成功后与失败修补共用） */
  const [canonDraftOpen, setCanonDraftOpen] = useState(false);
  const [canonDraft, setCanonDraft] = useState<Canon | null>(null);
  const [canonSaving, setCanonSaving] = useState(false);
  const [canonError, setCanonError] = useState('');
  /** Writing Profile Engine：用户选择的创作画像（未选择时保持默认推荐） */
  const [profileOptions, setProfileOptions] = useState<WritingProfileOptions | null>(null);
  const [profile, setProfile] = useState<WritingProfileSelection>({
    primary: 'urban',
    subgenre: 'workplace',
    pov: 'third_person_limited',
    voice: 'conversational',
    pacing: 'fast',
    storyDrive: 'career',
    hookIntensity: 'light',
    source: 'recommended',
  });
  /** 模型产出不合格时保留的半成品（服务端 canon_draft_json） */
  const [salvage, setSalvage] = useState<Canon | null>(null);

  const job = useJobStream(jobId);
  const restored = useRef(false);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    void api.profileOptions()
      .then((options) => { if (active) setProfileOptions(options); })
      .catch(() => { /* 选项加载失败不阻断旧版建书：仍可提交后端已支持的选择 */ });
    return () => { active = false; };
  }, []);

  const selectedGenreOption = profileOptions?.genres.find((item) => item.id === profile.primary);

  const changeProfilePrimary = (primary: string, source: 'user' | 'recommended' = 'user'): void => {
    const option = profileOptions?.genres.find((item) => item.id === primary);
    setProfile((prev) => ({
      ...prev,
      primary,
      subgenre: option?.subgenres[0]?.id ?? 'general',
      voice: option?.defaultVoice ?? prev.voice,
      pacing: option?.defaultPacing ?? prev.pacing,
      storyDrive: option?.defaultDrive ?? prev.storyDrive,
      hookIntensity: option?.defaultHookIntensity ?? prev.hookIntensity,
      source,
    }));
  };

  const formDirty = form.title.trim() !== ''
    || form.topic.trim() !== ''
    || form.coreSetting.trim() !== ''
    || form.genre !== DEFAULT_BOOK_FORM.genre
    || form.platform !== DEFAULT_BOOK_FORM.platform
    || form.totalChapters !== DEFAULT_BOOK_FORM.totalChapters
    || form.volumeSize !== DEFAULT_BOOK_FORM.volumeSize
    || form.wordsPerChapter !== DEFAULT_BOOK_FORM.wordsPerChapter;
  const guardEnabled = step > 1 || Boolean(bookId) || formDirty;
  const { pendingHref, cancel: cancelLeave } = useUnsavedGuard(guardEnabled);

  const planVolumeLimit = user?.limits?.volumeSize ?? BOOK_LIMITS.volumeSize.max;
  const volumeSize = effectiveVolumeSize(form.volumeSize, planVolumeLimit);
  const volumes = useMemo(() => totalVolumes(form.totalChapters, volumeSize), [form.totalChapters, volumeSize]);
  const totalWords = Math.max(0, form.totalChapters) * Math.max(0, form.wordsPerChapter);

  // 上限的唯一事实源在服务端（plans.ts）；拿不到 limits 时不猜数字，交给服务端裁决
  const bookLimit = user?.limits?.books ?? Number.POSITIVE_INFINITY;
  // 已有草稿书时不拦：这本已经占用了额度，继续生成不新增书
  const planBlocked = !bookId
    && (Boolean(user?.trialExpired) || (user?.bookCount ?? 0) >= bookLimit);

  const hasCanon = Boolean(canon);

  /** 拉取服务端状态：canon 已存在→预览；任务在跑→继续订阅；失败→可操作失败态。 */
  const syncBook = useCallback(async (id: string): Promise<BookDetail | null> => {
    try {
      const detail = await api.book(id);
      setForm(formOf(detail));
      setBookId(detail.id);
      if (detail.writingProfile) {
        setProfile({
          primary: detail.writingProfile.genre.primary,
          subgenre: detail.writingProfile.genre.subgenre,
          pov: detail.writingProfile.narrative.pov,
          voice: detail.writingProfile.narrative.voice,
          pacing: detail.writingProfile.narrative.pacing,
          storyDrive: detail.writingProfile.storyEngine.primaryDrive,
          hookIntensity: detail.writingProfile.ending.hookIntensity,
          source: detail.writingProfileSource === 'recommended' ? 'recommended' : 'user',
        });
      }
      // 模型产出不合格时保留的半成品：失败态据此提供「手动补齐人物」
      setSalvage(detail.canonDraft ?? null);

      if (detail.canon) {
        setCanon(detail.canon);
        setFailure(null);
        setJobId('');
        setPhase('canonPreview');
        setStep(2);
        // 这本书已完成：清理草稿，下一次新建必须是空白表单
        if (user?.id) clearDraft(user.id);
        return detail;
      }
      if (detail.canonJob?.status === 'queued' || detail.canonJob?.status === 'running') {
        setJobId(detail.canonJob.id);
        setPhase('canonRunning');
        setStep(2);
        return detail;
      }
      if (detail.canonJob?.status === 'failed') {
        setFailure({ code: detail.canonJob.errorCode, message: detail.canonJob.message });
        setPhase('canonFailed');
        setStep(2);
        return detail;
      }
      setPhase('form');
      setStep(1);
      return detail;
    } catch (caught) {
      // 草稿指向的书已被删除（或不属于当前账号）：清掉本地草稿重新开始
      if (caught instanceof ApiError && caught.status === 404) {
        if (user?.id) clearDraft(user.id);
        setBookId('');
        setJobId('');
        setClientToken(newClientToken());
      }
      return null;
    }
  }, [user?.id]);

  // 进入页面恢复草稿（只执行一次，避免覆盖用户后续编辑）
  useEffect(() => {
    if (!user?.id || restored.current) return;
    restored.current = true;

    // 从书架点“新建”时强制空白：不能把上一本已完成的书当草稿恢复
    if (searchParams.get('new') === '1') {
      clearDraft(user.id);
      setClientToken(newClientToken());
      return;
    }

    const requestedBookId = searchParams.get('book') ?? '';
    const draft = loadDraft(user.id);
    // 既没有本地草稿、也不是从书架带进来时，保持空白表单
    if (!draft && !requestedBookId) return;

    if (draft) {
      setForm(draft.form);
      setStep(draft.step);
    }
    setClientToken(draft?.clientToken || newClientToken());

    // 书架「继续设定」优先：本地草稿可能已过期或换了设备
    const targetBookId = requestedBookId || draft?.bookId || '';
    if (targetBookId) {
      setBookId(targetBookId);
      void syncBook(targetBookId);
    } else {
      setStep(1);
    }
  }, [user?.id, syncBook, searchParams]);

  // 表单变化 500ms 防抖写入草稿；canon 预览阶段不再写回，避免清掉后又恢复旧书
  useEffect(() => {
    if (!user?.id || !restored.current || phase === 'canonPreview') return;
    const timer = setTimeout(() => {
      saveDraft(user.id, { form, step, bookId, jobId, clientToken, completed: false });
    }, 500);
    return () => clearTimeout(timer);
  }, [user?.id, form, step, bookId, jobId, clientToken, phase]);

  // 任务终态：成功后以服务端书籍为准，失败则进入可重试/可回退/可删除的失败态
  useEffect(() => {
    if (!job || !bookId) return;
    if (job.status === 'succeeded') {
      void syncBook(bookId);
    } else if (job.status === 'failed') {
      setFailure({ code: job.errorCode, message: job.error ?? job.message });
      setPhase('canonFailed');
      setJobId('');
      setStep(2);
    }
  }, [job?.id, job?.status, bookId, syncBook]);

  const update = (patch: Partial<BookForm>) => {
    setForm((previous) => ({ ...previous, ...patch }));
    if (patch.genre !== undefined && profile.source === 'recommended') {
      const mapped = guessPrimaryGenre(patch.genre);
      if (profileOptions?.genres.some((item) => item.id === mapped)) {
        changeProfilePrimary(mapped, 'recommended');
      }
    }
  };

  const clampField = (key: 'totalChapters' | 'volumeSize' | 'wordsPerChapter') => {
    const limit = BOOK_LIMITS[key];
    update({ [key]: clampNumber(form[key], limit.min, limit.max) });
  };

  const resetAll = () => {
    if (user?.id) clearDraft(user.id);
    setForm(DEFAULT_BOOK_FORM);
    setErrors({});
    setPhase('form');
    setStep(1);
    setBookId('');
    setJobId('');
    setClientToken(newClientToken());
    setCanon(null);
    setFailure(null);
    setError('');
  };

  const generate = async () => {
    if (submitting.current) return;
    const nextErrors = validateBookForm(form);
    setErrors(nextErrors);
    if (hasBookFormErrors(nextErrors)) {
      window.setTimeout(() => {
        const first = document.querySelector<HTMLElement>('[aria-invalid="true"]');
        first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        first?.focus();
      }, 0);
      return;
    }
    if (planBlocked) return;

    // canon 已生成：只允许改书名，保存后回到预览
    if (canon && bookId) {
      submitting.current = true;
      setError('');
      try {
        await api.updateBook(bookId, { title: form.title.trim(), stylePreset: form.stylePreset });
        await syncBook(bookId);
      } catch (caught) {
        setError(messageOf(caught, '保存失败，请稍后重试'));
      } finally {
        submitting.current = false;
      }
      return;
    }

    submitting.current = true;
    setError('');
    setFailure(null);
    setPhase('creating');
    setStep(2);

    const profileForSubmit: WritingProfileSelection = profile.source === 'recommended' && form.genre
      ? { ...profile, primary: guessPrimaryGenre(form.genre) }
      : profile;
    let id = bookId;
    let createdNow = false;
    try {
      let reused = false;
      if (!id) {
        const createBook = (token: string) => api.createBook({
          ...form, volumeSize, clientToken: token,
          ...(profileForSubmit.primary ? { writingProfile: profileForSubmit } : {}),
        });
        let created: Awaited<ReturnType<typeof api.createBook>>;
        try {
          created = await createBook(clientToken);
        } catch (caught) {
          // 旧草稿 token 已用于另一本书：换新 token 重试，不能静默加载旧书
          if (caught instanceof ApiError && caught.code === 'client_token_conflict') {
            const nextToken = newClientToken();
            setClientToken(nextToken);
            created = await createBook(nextToken);
          } else {
            throw caught;
          }
        }
        id = created.id;
        reused = created.reused;
        createdNow = !created.reused;
        setBookId(id);
        // 同步 bookCount：书架与下一次建书的上限判断都依赖它
        await refresh();
      }

      // 返回修改后重新生成：先把改动持久化，服务端才会用新设定生成
      if (!reused && !canon) {
        await api.updateBook(id, { ...form, volumeSize });
      }
      // 已有草稿 / 旧书返回修改：画像走独立接口，新书已在 createBook 时落库
      if (!createdNow && !canon && profileForSubmit.primary) {
        await api.updateBookProfile(id, profileForSubmit);
      }

      const planned = await api.planBook(id);
      setJobId(planned.jobId);
      setPhase('canonRunning');
    } catch (caught) {
      if (caught instanceof ApiError && id && (caught.code === 'canon_ready' || caught.code === 'canon_locked')) {
        // 任务已在别处成功 / canon 已生成：直接读取服务端状态
        await syncBook(id);
        return;
      }
      const message = messageOf(caught);
      setError(message);
      setFailure({ code: caught instanceof ApiError ? caught.code ?? null : null, message });
      setPhase('canonFailed');
    } finally {
      submitting.current = false;
    }
  };

  /** 打开设定卡编辑器：以传入的 canon 为初值做副本，取消不影响原值。 */
  const openCanonEditor = (source: Canon) => {
    setCanonDraft(structuredClone(source));
    setCanonError('');
    setCanonDraftOpen(true);
  };

  const closeCanonEditor = () => {
    setCanonDraftOpen(false);
    setCanonError('');
  };

  /** 本地先按服务端同一口径拦一遍（apps/api/src/canon.ts#validateCanon），避免白跑一次请求。 */
  const canonIssues = (draft: Canon): string[] => {
    const issues: string[] = [];
    if (!draft.worldview) issues.push('缺少世界观');
    if (!draft.main_line) issues.push('缺少主线');
    if ((draft.protagonist_team ?? []).length < 2) issues.push('主角团至少 2 人');
    if ((draft.invariant_rules ?? []).length < 3) issues.push('铁律至少 3 条');
    if ((draft.protagonist_team ?? []).some((item) => !item.name?.trim())) issues.push('每位人物都要有姓名');
    return issues;
  };

  /** 保存设定卡：已建卡时是普通编辑；未建卡时（模型失败后补齐）服务端会一并完成状态迁移。 */
  const saveCanonEdit = async () => {
    if (!bookId || !canonDraft) return;
    const issues = canonIssues(canonDraft);
    if (issues.length > 0) {
      setCanonError(`还差：${issues.join('、')}`);
      return;
    }
    setCanonSaving(true);
    setCanonError('');
    try {
      const saved = await api.updateCanon(bookId, canonDraft as unknown as Record<string, unknown>);
      setCanon(saved.canon as Canon);
      setSalvage(null);
      setCanonDraftOpen(false);
      setFailure(null);
      setPhase('canonPreview');
      setStep(2);
    } catch (caught) {
      setCanonError(messageOf(caught, '保存失败，请稍后重试'));
    } finally {
      setCanonSaving(false);
    }
  };

  const retry = async () => {
    if (!bookId) {
      setPhase('form');
      setStep(1);
      return;
    }
    setFailure(null);
    setError('');
    setPhase('creating');
    try {
      const planned = await api.planBook(bookId);
      setJobId(planned.jobId);
      setPhase('canonRunning');
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'canon_ready') {
        await syncBook(bookId);
        return;
      }
      const message = messageOf(caught);
      setError(message);
      setFailure({ code: caught instanceof ApiError ? caught.code ?? null : null, message });
      setPhase('canonFailed');
    }
  };

  const backToEdit = () => {
    setPhase('form');
    setStep(1);
    setFailure(null);
    setError('');
  };

  const requestDelete = () => {
    if (!bookId) {
      resetAll();
      return;
    }
    setConfirmAction('delete');
  };

  const deleteBookDraft = async () => {
    if (!bookId) return;
    setDeleting(true);
    setError('');
    try {
      await api.deleteBook(bookId);
      if (user?.id) clearDraft(user.id);
      resetAll();
      await refresh();
    } catch (caught) {
      setError(messageOf(caught, '删除失败，请稍后重试'));
    } finally {
      setDeleting(false);
      setConfirmAction(null);
    }
  };

  const leavePage = () => {
    if (guardEnabled) {
      setConfirmAction('leave');
      return;
    }
    navigate('/app');
  };

  const startFirstVolume = async () => {
    if (!bookId) return;
    if (user?.id) clearDraft(user.id);
    setError('');
    try {
      if (user?.plan === 'trial') await api.generateNext(bookId);
      else await api.generate(bookId, 1);
      navigate(`/app/books/${bookId}?job=1`);
    } catch (caught) {
      setError(messageOf(caught, '启动失败'));
    }
  };

  const canNext = form.title.trim().length > 0
    && form.topic.trim().length >= BOOK_LIMITS.topic.min
    && !planBlocked;

  const currentStage = job?.stage || (phase === 'creating' ? '正在创建书籍' : '排队中');
  // 已知失败码给可操作文案；未知码（plan_limit / trial_expired 等）直接展示服务端说明
  const failureHint = failure
    ? (failure.code && FAILURE_HINT[failure.code] ? FAILURE_HINT[failure.code] : failure.message)
    : '';
  const showTechDetail = Boolean(failure && failure.message !== failureHint);

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <button className="inline-flex items-center gap-1.5 text-[13px] text-ink-soft transition hover:text-ink" onClick={leavePage}>
        <ArrowLeft size={14} /> 返回书架
      </button>

      <div className="mt-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label">开新书</p>
          <h1 className="mt-2 font-serif text-[30px] leading-tight tracking-tight">先立设定，再写第一章</h1>
        </div>
        <div className="flex items-center gap-2">
          {[1, 2, 3].map((index) => (
            <div key={index} className="flex items-center gap-2">
              <span
                className={cn(
                  'grid h-7 w-7 place-items-center rounded-full text-[12px] font-medium transition',
                  step > index ? 'bg-moss/15 text-moss' : step === index ? 'bg-teal-600 text-white' : 'bg-ink/6 text-ink-faint',
                )}
              >
                {step > index ? <Check size={13} /> : index}
              </span>
              {index < 3 ? <span className={cn('h-px w-10', step > index ? 'bg-moss/40' : 'bg-ink/10')} /> : null}
            </div>
          ))}
        </div>
      </div>

      {!user?.hasKey ? (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-600/20 bg-teal-600/[0.05] px-4 py-3 text-[12.5px] text-teal-900">
          <span>当前未绑定 API Key，将使用演示数据跑通流程；绑定后生成结果会替换为真实模型输出。</span>
          <button
            onClick={() => navigate('/app/settings')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-600/30 bg-white px-2.5 py-1 text-[12px] text-teal-800 hover:border-teal-600/50"
          >
            <Settings size={13} /> 去绑定
          </button>
        </div>
      ) : null}

      {planBlocked ? (
        <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-clay/25 bg-clay/[0.06] px-4 py-3 text-[13px] text-clay">
          <span>
            {user?.trialExpired
              ? '免费试用已结束：不能新建书籍，但已有书籍仍可阅读、改稿与导出。'
              : `当前方案最多创建 ${bookLimit} 本书。升级方案或删除旧书后可继续新建。`}
          </span>
          <Link
            to="/app/settings"
            className="inline-flex h-7 items-center rounded-lg bg-clay px-2.5 text-[12px] font-medium text-white transition hover:bg-clay/90"
          >
            去升级
          </Link>
        </div>
      ) : null}

      {error ? <p className="mt-6 rounded-xl border border-brick/20 bg-brick/5 px-4 py-3 text-[13px] text-brick">{error}</p> : null}

      <div className="mt-8 grid gap-8 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="surface p-6">
          {step === 1 ? (
            <div className="space-y-5">
              {hasCanon ? (
                <p className="rounded-xl border border-ink/10 bg-paper px-3.5 py-2.5 text-[12px] text-ink-soft">
                  设定卡已生成，为避免正文前后不一致，只能修改书名；其余字段已锁定。
                </p>
              ) : bookId ? (
                <p className="rounded-xl border border-clay/25 bg-clay/[0.05] px-3.5 py-2.5 text-[12px] text-clay">
                  上次的设定卡没有完成。修改后重新生成，或直接回到失败页重试。
                </p>
              ) : null}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="title">书名</label>
                  <input
                    id="title"
                    className="field"
                    value={form.title}
                    maxLength={BOOK_LIMITS.title.max}
                    aria-invalid={Boolean(errors.title)}
                    aria-describedby={errors.title ? 'title-error' : undefined}
                    onChange={(event) => update({ title: event.target.value })}
                    placeholder="例如：济世积分"
                  />
                  {errors.title ? <p id="title-error" className="mt-1 text-[11.5px] text-brick">{errors.title}</p> : null}
                </div>
                <div>
                  <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="genre">题材</label>
                  {customGenre ? (
                    <>
                      <input
                        id="genre"
                        className="field"
                        value={form.genre}
                        maxLength={BOOK_LIMITS.genre.max}
                        disabled={hasCanon}
                        aria-invalid={Boolean(errors.genre)}
                        aria-describedby={errors.genre ? 'genre-error' : undefined}
                        onChange={(event) => update({ genre: event.target.value })}
                        placeholder="自定义题材，例如：星际拓荒·种田"
                      />
                      <button
                        type="button"
                        disabled={hasCanon}
                        onClick={() => setCustomGenre(false)}
                        className="mt-1.5 text-[11.5px] text-teal-700 hover:underline disabled:opacity-50"
                      >
                        从预设里选
                      </button>
                    </>
                  ) : (
                    <div className="relative">
                      <select
                        id="genre"
                        className="field appearance-none pr-9"
                        value={form.genre}
                        disabled={hasCanon}
                        aria-invalid={Boolean(errors.genre)}
                        aria-describedby={errors.genre ? 'genre-error' : undefined}
                        onChange={(event) => {
                          if (event.target.value === CUSTOM_GENRE) {
                            setCustomGenre(true);
                            return;
                          }
                          update({ genre: event.target.value });
                        }}
                      >
                        {!form.genre ? <option value="" disabled>请选择题材</option> : null}
                        {genreOptions(form.genre).map((item) => (
                          <option key={item.value} value={item.value}>{item.value}</option>
                        ))}
                        <option value={CUSTOM_GENRE}>自定义…</option>
                      </select>
                      <ChevronDown size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-faint" />
                    </div>
                  )}
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] leading-relaxed text-ink-faint">
                    <span>{customGenre ? '自定义题材会作为【类型】写进生成提示词。' : genreHint(form.genre)}</span>
                    {genreEngineLabel(form.genre) ? (
                      <span className="chip border-ink/10 bg-white/70 text-[10px] text-ink-soft">{genreEngineLabel(form.genre)}</span>
                    ) : null}
                  </p>
                  {errors.genre ? <p id="genre-error" className="mt-1 text-[11.5px] text-brick">{errors.genre}</p> : null}
                </div>
              </div>

              <div>
                <p className="mb-2 text-[12.5px] text-ink-soft">目标平台</p>
                <div className="grid grid-cols-2 gap-2">
                  {PLATFORMS.map((item) => (
                    <button
                      key={item.id}
                      disabled={hasCanon}
                      onClick={() => update({ platform: item.id })}
                      className={cn(
                        'rounded-xl border px-3.5 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-60',
                        form.platform === item.id
                          ? 'border-teal-600/40 bg-teal-600/[0.06] shadow-[0_0_0_1px_rgba(42,107,124,0.15)]'
                          : 'border-ink/10 bg-white/60 hover:border-ink/20',
                      )}
                    >
                      <p className="text-[13px] font-medium">{item.name}</p>
                      <p className="mt-0.5 text-[11.5px] text-ink-faint">{item.hint}</p>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-2 text-[12.5px] text-ink-soft">文风预设</p>
                <div className="grid grid-cols-2 gap-2">
                  {STYLE_PRESET_OPTIONS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => update({ stylePreset: item.id })}
                      className={cn(
                        'rounded-xl border px-3.5 py-3 text-left transition',
                        form.stylePreset === item.id
                          ? 'border-teal-600/40 bg-teal-600/[0.06] shadow-[0_0_0_1px_rgba(42,107,124,0.15)]'
                          : 'border-ink/10 bg-white/60 hover:border-ink/20',
                      )}
                    >
                      <p className="text-[13px] font-medium">{item.label}</p>
                      <p className="mt-0.5 text-[11.5px] text-ink-faint">{item.hint}</p>
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-faint">
                  决定正文的文风取向；AI 套话、字数、引号外第一人称等硬质量门不受预设影响。设定卡生成后仍可调整，只作用于后续章节。
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="topic">一句话主题（≥ 8 字）</label>
                <textarea
                  id="topic"
                  rows={3}
                  className="field resize-none leading-relaxed"
                  value={form.topic}
                  maxLength={BOOK_LIMITS.topic.max}
                  disabled={hasCanon}
                  aria-invalid={Boolean(errors.topic)}
                  aria-describedby={errors.topic ? 'topic-error' : undefined}
                  onChange={(event) => update({ topic: event.target.value })}
                  placeholder="江海大学大二学生陈默觉醒济世积分系统：只有真实帮助他人才能获得积分，单类奖励上限三次，透支必须付出不可逆的代价。"
                />
                <div className="mt-1 flex items-center justify-between">
                  {errors.topic
                    ? <p id="topic-error" className="text-[11.5px] text-brick">{errors.topic}</p>
                    : <span />}
                  <span className="text-[11px] text-ink-faint">{form.topic.trim().length}/{BOOK_LIMITS.topic.max}</span>
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-[12.5px] text-ink-soft" htmlFor="setting">核心设定（可选）</label>
                <textarea
                  id="setting"
                  rows={2}
                  className="field resize-none leading-relaxed"
                  value={form.coreSetting}
                  maxLength={BOOK_LIMITS.coreSetting.max}
                  disabled={hasCanon}
                  onChange={(event) => update({ coreSetting: event.target.value })}
                  placeholder="现代都市校园，无超自然力量；系统仅主角可见，能力有明确代价。"
                />
                {errors.coreSetting ? <p className="mt-1 text-[11.5px] text-brick">{errors.coreSetting}</p> : null}
              </div>

              <div>
                <p className="mb-2 text-[12.5px] text-ink-soft">篇幅</p>
                <div className="flex flex-wrap gap-2">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.name}
                      disabled={hasCanon}
                      onClick={() => update({
                        totalChapters: preset.chapters,
                        volumeSize: preset.volumeSize,
                        wordsPerChapter: preset.words,
                      })}
                      className={cn(
                        'rounded-lg border px-3 py-2 text-[12.5px] transition disabled:cursor-not-allowed disabled:opacity-60',
                        form.totalChapters === preset.chapters && form.volumeSize === preset.volumeSize
                          ? 'border-teal-600/40 bg-teal-600/[0.06] text-teal-800'
                          : 'border-ink/10 bg-white/60 text-ink-soft hover:border-ink/20',
                      )}
                    >
                      {preset.name} · {preset.chapters} 章
                    </button>
                  ))}
                </div>
                {volumeSize !== form.volumeSize ? (
                  <p className="mt-2 text-[11.5px] text-clay">
                    当前方案每卷最多 {volumeSize} 章，已按有效值计算总卷数。
                  </p>
                ) : user?.plan === 'trial' ? (
                  <p className="mt-2 text-[11.5px] text-ink-faint">免费版每卷最多 3 章，正文每天可生成 1 章。</p>
                ) : null}
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="text-[11.5px] text-ink-faint">
                    总章数
                    <input
                      type="number"
                      className="field mt-1"
                      value={Number.isFinite(form.totalChapters) ? form.totalChapters : ''}
                      min={BOOK_LIMITS.totalChapters.min}
                      max={BOOK_LIMITS.totalChapters.max}
                      disabled={hasCanon}
                      aria-invalid={Boolean(errors.totalChapters)}
                      aria-describedby={errors.totalChapters ? 'total-chapters-error' : undefined}
                      onChange={(event) => update({ totalChapters: Number(event.target.value) })}
                      onBlur={() => clampField('totalChapters')}
                    />
                    {errors.totalChapters ? <span id="total-chapters-error" className="mt-1 block text-brick">{errors.totalChapters}</span> : null}
                  </label>
                  <label className="text-[11.5px] text-ink-faint">
                    每卷章数
                    <input
                      type="number"
                      className="field mt-1"
                      value={Number.isFinite(form.volumeSize) ? form.volumeSize : ''}
                      min={BOOK_LIMITS.volumeSize.min}
                      max={BOOK_LIMITS.volumeSize.max}
                      disabled={hasCanon}
                      aria-invalid={Boolean(errors.volumeSize)}
                      aria-describedby={errors.volumeSize ? 'volume-size-error' : undefined}
                      onChange={(event) => update({ volumeSize: Number(event.target.value) })}
                      onBlur={() => clampField('volumeSize')}
                    />
                    {errors.volumeSize ? <span id="volume-size-error" className="mt-1 block text-brick">{errors.volumeSize}</span> : null}
                  </label>
                  <label className="text-[11.5px] text-ink-faint">
                    每章字数
                    <input
                      type="number"
                      className="field mt-1"
                      value={Number.isFinite(form.wordsPerChapter) ? form.wordsPerChapter : ''}
                      min={BOOK_LIMITS.wordsPerChapter.min}
                      max={BOOK_LIMITS.wordsPerChapter.max}
                      step={50}
                      disabled={hasCanon}
                      aria-invalid={Boolean(errors.wordsPerChapter)}
                      aria-describedby={errors.wordsPerChapter ? 'words-error' : undefined}
                      onChange={(event) => update({ wordsPerChapter: Number(event.target.value) })}
                      onBlur={() => clampField('wordsPerChapter')}
                    />
                    {errors.wordsPerChapter ? <span id="words-error" className="mt-1 block text-brick">{errors.wordsPerChapter}</span> : null}
                  </label>
                </div>
              </div>

              <div className="rounded-xl border border-ink/8 bg-paper/50 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-[13px] font-medium">创作画像</p>
                  <span className="text-[11.5px] text-ink-faint">决定题材写法、叙事视角、文风、节奏与故事驱动力；修改只影响后续章节</span>
                </div>
                {profileOptions ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="text-[11.5px] text-ink-faint">
                      一级题材
                      <select
                        className="field mt-1"
                        value={profile.primary}
                        disabled={hasCanon || phase === 'creating'}
                        onChange={(event) => changeProfilePrimary(event.target.value)}
                      >
                        {profileOptions.genres.map((genre) => (
                          <option key={genre.id} value={genre.id}>{genre.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="text-[11.5px] text-ink-faint">
                      细分题材
                      <select
                        className="field mt-1"
                        value={profile.subgenre ?? 'general'}
                        disabled={hasCanon || phase === 'creating'}
                        onChange={(event) => setProfile((prev) => ({ ...prev, subgenre: event.target.value, source: 'user' }))}
                      >
                        {(selectedGenreOption?.subgenres.length ? selectedGenreOption.subgenres : [{ id: 'general', label: '通用' }])
                          .map((subgenre) => (
                            <option key={subgenre.id} value={subgenre.id}>{subgenre.label}</option>
                          ))}
                      </select>
                    </label>
                    <label className="text-[11.5px] text-ink-faint">
                      叙事视角
                      <select
                        className="field mt-1"
                        value={profile.pov ?? 'third_person_limited'}
                        disabled={hasCanon || phase === 'creating'}
                        onChange={(event) => setProfile((prev) => ({ ...prev, pov: event.target.value, source: 'user' }))}
                      >
                        {profileOptions.povs.map((pov) => <option key={pov.id} value={pov.id}>{pov.label}</option>)}
                      </select>
                    </label>
                    <label className="text-[11.5px] text-ink-faint">
                      语言风格
                      <select
                        className="field mt-1"
                        value={profile.voice ?? 'conversational'}
                        disabled={hasCanon || phase === 'creating'}
                        onChange={(event) => setProfile((prev) => ({ ...prev, voice: event.target.value, source: 'user' }))}
                      >
                        {profileOptions.voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.label}</option>)}
                      </select>
                    </label>
                    <label className="text-[11.5px] text-ink-faint">
                      叙事节奏
                      <select
                        className="field mt-1"
                        value={profile.pacing ?? 'fast'}
                        disabled={hasCanon || phase === 'creating'}
                        onChange={(event) => setProfile((prev) => ({ ...prev, pacing: event.target.value, source: 'user' }))}
                      >
                        {profileOptions.pacings.map((pacing) => <option key={pacing.id} value={pacing.id}>{pacing.label}</option>)}
                      </select>
                    </label>
                    <label className="text-[11.5px] text-ink-faint">
                      故事驱动力
                      <select
                        className="field mt-1"
                        value={profile.storyDrive ?? 'career'}
                        disabled={hasCanon || phase === 'creating'}
                        onChange={(event) => setProfile((prev) => ({ ...prev, storyDrive: event.target.value, source: 'user' }))}
                      >
                        {profileOptions.storyDrives.map((drive) => <option key={drive.id} value={drive.id}>{drive.label}</option>)}
                      </select>
                    </label>
                  </div>
                ) : (
                  <p className="mt-2 text-[11.5px] text-ink-faint">正在加载创作画像选项…</p>
                )}
                <p className="mt-2 text-[11px] leading-relaxed text-ink-faint">
                  {selectedGenreOption
                    ? `当前画像：${selectedGenreOption.label} · ${selectedGenreOption.description}；支持随时在书籍详情页调整。`
                    : '未选择时按传统创作模式运行。'}
                </p>
              </div>

              <div className="flex items-center justify-between border-t border-ink/8 pt-5">
                <p className="text-[12px] text-ink-faint">
                  预计 {volumes} 卷 · 每卷 {volumeSize} 章 · 全书约 {formatWords(totalWords)} 字
                </p>
                <button
                  disabled={!canNext || phase === 'creating'}
                  onClick={() => { void generate(); }}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white transition hover:bg-teal-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Sparkles size={15} />
                  {hasCanon ? '保存书名' : bookId ? '重新生成设定卡' : '生成设定卡'}
                </button>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div>
              {phase === 'creating' || phase === 'canonRunning' ? (
                <div className="py-10">
                  <Loader2 size={22} className="animate-spin text-teal-600" />
                  <p className="mt-5 font-serif text-[20px]">{currentStage}…</p>
                  <p className="mt-2 text-[12.5px] text-ink-faint">
                    通常需要 30–90 秒。可以刷新或关闭页面，回来后会继续显示真实进度。
                  </p>
                  <div className="mt-6 h-1 w-full overflow-hidden rounded-full bg-ink/6">
                    <div className="h-full w-full animate-shimmer rounded-full bg-teal-500/50 bg-[length:200%_100%]" />
                  </div>
                  <p className="mt-3 text-[11.5px] text-ink-faint">进度来自服务端任务阶段，不以固定百分比估算。</p>
                </div>
              ) : null}

              {phase === 'canonFailed' && failure ? (
                <div className="py-6">
                  <div className="flex items-start gap-3 rounded-xl border border-brick/20 bg-brick/[0.04] px-4 py-3.5">
                    <AlertTriangle size={17} className="mt-0.5 shrink-0 text-brick" />
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-brick">设定卡没有生成成功</p>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{failureHint}</p>
                      {showTechDetail ? (
                        <p className="mt-1.5 break-words text-[11px] text-ink-faint">
                          技术信息：{failure.message.slice(0, 200)}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <p className="mt-4 text-[12px] leading-relaxed text-ink-faint">
                    这本书已保留为草稿，不会重复占用方案额度；如果 24 小时内不处理，系统会自动清理。
                  </p>
                  {salvage ? (
                    <p className="mt-3 rounded-lg border border-teal-600/20 bg-teal-600/[0.04] px-3 py-2 text-[12px] leading-relaxed text-ink-soft">
                      模型这次的输出结构不完整，已保留成草稿。点「手动补齐人物」把它改好直接保存即可，不用再消耗一次模型调用。
                    </p>
                  ) : null}
                  <div className="mt-5 flex flex-wrap gap-2.5 border-t border-ink/8 pt-5">
                    {salvage ? (
                      <button
                        onClick={() => openCanonEditor(salvage)}
                        className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white hover:bg-teal-500"
                      >
                        <Users size={14} /> 手动补齐人物
                      </button>
                    ) : null}
                    <button
                      onClick={() => { void retry(); }}
                      className={cn(
                        'inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-medium',
                        salvage
                          ? 'border border-ink/12 bg-white text-ink hover:border-teal-500/40'
                          : 'bg-teal-600 text-white hover:bg-teal-500',
                      )}
                    >
                      <RotateCcw size={14} /> 重试生成
                    </button>
                    <button
                      onClick={backToEdit}
                      className="inline-flex h-10 items-center rounded-xl border border-ink/12 bg-white px-4 text-[13.5px] text-ink hover:border-teal-500/40"
                    >
                      返回修改
                    </button>
                    <button
                      onClick={requestDelete}
                      disabled={deleting}
                      className="inline-flex h-10 items-center gap-2 rounded-xl border border-brick/25 bg-white px-4 text-[13.5px] text-brick hover:bg-brick/[0.04] disabled:opacity-50"
                    >
                      {deleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                      删除这本书
                    </button>
                  </div>
                </div>
              ) : null}

              {phase === 'canonPreview' && canon ? (
                <div>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="label">设定卡已建立</p>
                      <h2 className="mt-1.5 font-serif text-[22px]">{form.title}</h2>
                    </div>
                    <span className="chip border-moss/25 bg-moss/10 text-moss"><Check size={12} /> 已建立</span>
                  </div>

                  {canonDraftOpen && canonDraft ? (
                    <div className="mt-5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Users size={15} className="text-teal-700" />
                        <h3 className="text-[13px] font-medium">主角团</h3>
                        <span className="text-[11px] text-ink-faint">模型已生成，可改设定、增删与调序</span>
                      </div>
                      <div className="mt-3">
                        <CastEditor
                          value={canonDraft.protagonist_team ?? []}
                          onChange={(next) => setCanonDraft({ ...canonDraft, protagonist_team: next })}
                          disabled={canonSaving}
                        />
                      </div>
                      <label className="mt-4 block">
                        <span className="mb-1 block text-[12.5px] text-ink-soft">不可违背的铁律（一行一条，至少 3 条）</span>
                        <textarea
                          className="field min-h-[96px] resize-y py-2 leading-relaxed"
                          value={(canonDraft.invariant_rules ?? []).join('\n')}
                          disabled={canonSaving}
                          onChange={(event) => setCanonDraft({
                            ...canonDraft,
                            invariant_rules: event.target.value.split('\n').map((line) => line.trim()).filter(Boolean),
                          })}
                          placeholder={'能力的代价必须写清\n绝不能背叛同伴'}
                        />
                      </label>
                      {canonError ? (
                        <p role="alert" className="mt-3 rounded-lg border border-brick/25 bg-brick/[0.05] px-3 py-2 text-[12px] leading-relaxed text-brick">
                          {canonError}
                        </p>
                      ) : null}
                      <div className="mt-4 flex flex-wrap items-center gap-2.5">
                        <button
                          onClick={() => { void saveCanonEdit(); }}
                          disabled={canonSaving}
                          className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white hover:bg-teal-500 disabled:opacity-60"
                        >
                          {canonSaving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                          {canonSaving ? '保存中' : '保存设定卡'}
                        </button>
                        <button
                          onClick={closeCanonEditor}
                          disabled={canonSaving}
                          className="inline-flex h-10 items-center rounded-xl border border-ink/12 bg-white px-4 text-[13.5px] text-ink hover:border-teal-500/40 disabled:opacity-60"
                        >
                          取消
                        </button>
                        <p className="text-[11px] leading-relaxed text-ink-faint">
                          保存后立即生效；已生成的章节不受影响，只作用于后续章节。
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-5 max-h-[520px] overflow-auto pr-1">
                      <CanonPreview canon={canon} />
                    </div>
                  )}

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink/8 pt-5">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => { setStep(1); setPhase('form'); }}
                        disabled={canonDraftOpen}
                        className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-ink/12 bg-white px-3.5 text-[13px] text-ink-soft hover:border-teal-500/40 disabled:opacity-50"
                      >
                        <ArrowLeft size={14} /> 上一步
                      </button>
                      {!canonDraftOpen ? (
                        <button
                          onClick={() => openCanonEditor(canon)}
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-ink/12 bg-white px-3.5 text-[13px] text-ink-soft hover:border-teal-500/40"
                        >
                          <Users size={14} /> 编辑人物
                        </button>
                      ) : null}
                      <p className="max-w-[260px] text-[11.5px] leading-relaxed text-ink-faint">
                        设定卡会注入每一章的写作与审稿；人物与铁律可随时修改。
                      </p>
                    </div>
                    <button
                      onClick={() => setStep(3)}
                      disabled={canonDraftOpen}
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white hover:bg-teal-500 disabled:opacity-60"
                    >
                      下一步
                      <ArrowRight size={15} />
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 3 ? (
            <div>
              <p className="label">卷结构</p>
              <h2 className="mt-1.5 font-serif text-[22px]">{volumes} 卷 · 每卷 {volumeSize} 章</h2>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
                卷蓝图只在需要时生成：第一次触发某一卷时，系统会为该卷补写 {volumeSize} 章的分工，并写回设定表。
              </p>
              <div className="mt-5 space-y-2">
                {Array.from({ length: Math.min(volumes, 6) }, (_, index) => (
                  <div key={index} className="flex items-center gap-3 rounded-xl border border-ink/8 bg-white/60 px-4 py-3">
                    <span className="grid h-7 w-7 place-items-center rounded-lg bg-teal-600/8 text-[12px] font-medium text-teal-700">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px]">第 {index + 1} 卷</p>
                      <p className="mt-0.5 text-[11.5px] text-ink-faint">
                        第 {index * volumeSize + 1}–{Math.min((index + 1) * volumeSize, form.totalChapters)} 章 · 蓝图待生成
                      </p>
                    </div>
                    <span className="chip border-ink/10 bg-paper text-ink-faint">计划中</span>
                  </div>
                ))}
                {volumes > 6 ? <p className="pl-1 text-[11.5px] text-ink-faint">其余 {volumes - 6} 卷将在触发时展开</p> : null}
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-ink/8 pt-5">
                <button
                  onClick={() => { void startFirstVolume(); }}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-teal-600 px-4 text-[13.5px] font-medium text-white hover:bg-teal-500"
                >
                  <Sparkles size={15} />
                  {user?.plan === 'trial' ? '生成第一章' : '生成第一卷'}
                </button>
                <button
                  onClick={() => {
                    if (user?.id) clearDraft(user.id);
                    navigate(`/app/books/${bookId}`);
                  }}
                  className="inline-flex h-10 items-center rounded-xl border border-ink/12 bg-white px-4 text-[13.5px] text-ink hover:border-teal-500/40"
                >
                  稍后再说
                </button>
                <button
                  onClick={() => setStep(2)}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-ink/12 bg-white px-3.5 text-[13px] text-ink-soft hover:border-teal-500/40"
                >
                  <ArrowLeft size={14} /> 上一步
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <aside className="space-y-4">
          <div className="surface-muted p-5">
            <p className="label">这一本会得到什么</p>
            <ul className="mt-3 space-y-2.5 text-[12.5px] leading-relaxed text-ink-soft">
              <li>一份不可变设定卡：世界观、能力代价、主角团、反派动机、铁律。</li>
              <li>每卷 {volumeSize} 章的任务分工，避免同一场戏写三遍。</li>
              <li>逐章质量门：字数、AI 套话、禁意象、视角红线。</li>
              <li>一份可 diff、可回滚的版本链。</li>
            </ul>
          </div>
          <div className="rounded-2xl border border-teal-600/20 bg-teal-600/[0.04] p-5">
            <p className="text-[12.5px] font-medium text-teal-800">关于 Key</p>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
              本工作台不代付模型费用。未绑定 Key 时会进入演示模式，生成结果仅用于体验界面与流程。
            </p>
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmAction === 'delete'}
        title="删除这本书的草稿？"
        description="草稿、设定卡与已填内容会一起删除，无法恢复；方案额度会立即释放。"
        confirmLabel="删除草稿"
        tone="danger"
        busy={deleting}
        onConfirm={() => void deleteBookDraft()}
        onClose={() => {
          if (!deleting) setConfirmAction(null);
        }}
      />

      <ConfirmDialog
        open={confirmAction === 'leave' || Boolean(pendingHref)}
        title="离开新建页？"
        description="已填内容会保存在本地草稿与书架中，下次回来可以继续；正在生成的设定卡不会中断。"
        confirmLabel="离开"
        onConfirm={() => {
          const target = pendingHref ?? '/app';
          cancelLeave();
          setConfirmAction(null);
          navigate(target);
        }}
        onClose={() => {
          cancelLeave();
          setConfirmAction(null);
        }}
      />
    </div>
  );
}
