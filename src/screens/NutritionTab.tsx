import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  AppState,
  AppStateStatus,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Polyline, Line, Circle } from 'react-native-svg';
import { ThemeColors, useTheme } from '../theme';
import {
  ConfirmItem,
  ConfirmSheetPhase,
  DEFAULT_DAILY_KCAL_TARGET,
  DiaryDay,
  DiaryEntry,
  EditFoodEntryResponse,
  EntryRowMutationState,
  FatSecretClient,
  FatSecretClientError,
  MEAL_ORDER,
  MealType,
  DaysWindowResult,
  OfflineQueueRecord,
  QueuedResolvedPayload,
  RecentFrequentFood,
  RollingKcalPoint,
  SessionSaveUndoRecord,
  SingleDeleteUndoRecord,
  ThresholdStatus,
  TurkishErrorCopy,
  UNDO_DELETE_WINDOW_MS,
  UNDO_SESSION_WINDOW_MS,
  buildComposerTextWithRecentFood,
  buildConfirmItemsFromDiaryEntries,
  computeMacroTotals,
  computeNutritionAnalytics,
  createSessionSaveUndoRecord,
  deleteDiaryEntry,
  enqueueRawDraft,
  enqueueResolvedBatch,
  fatSecretClient,
  flushOfflineResolvedQueue,
  formatDeleteConfirmation,
  formatLocalTimeHM,
  formatUnverifiedDaysSummary,
  generateIdempotencyKey,
  getDefaultMealForLocalTime,
  getNutritionStoreForClient,
  getTodayDateString,
  getYesterdayDateString,
  hasFatSecretCredentials,
  isUndoRecordActive,
  mapFatSecretErrorToTurkish,
  parseMealInput,
  readFoodPreferences,
  readOfflineQueue,
  readRecentFrequentFoodsFromCache,
  removeOfflineQueueRecord,
  resolveMealInput,
  subscribeFatSecretCredentials,
  undoConfirmSession,
  undoDeletedEntry,
} from '../services/fatsecret';
import { getAppSettings } from '../services/settings';
import {
  loadUseProxyMode,
  resolveNutritionConnection,
  subscribeNutritionConnection,
} from '../services/settings/nutritionConnection';
import { FoodLogComposer } from '../components/FoodLogComposer';
import { FoodLogConfirmModal } from '../components/FoodLogConfirmModal';
import { FoodLogQueueBanner } from '../components/FoodLogQueueBanner';
import { DetailedNutritionModal } from '../components/DetailedNutritionModal';
import { DiaryEntryRow } from '../components/DiaryEntryRow';
import { EditFoodEntryModal } from '../components/EditFoodEntryModal';
import { RecentFoodsRow } from '../components/RecentFoodsRow';
import { CustomAlertModal } from '../components/CustomAlertModal';

export interface NutritionTabProps {
  client?: FatSecretClient;
  /** Optional YYYY-MM-DD local date override (defaults to today in Europe/Istanbul). */
  date?: string;
  /** Optional daily calorie target override for 14-day analytics (defaults to 1600 kcal). */
  dailyKcalTarget?: number;
  /** Optional latest user bodyweight in kg for the 1.2 g/kg protein flag (omitted if unavailable). */
  bodyWeightKg?: number;
  /** Opens Settings scrolled directly to the "Beslenme Bağlantısı" section. */
  onOpenNutritionSettings?: () => void;
}

interface MealDisplayMeta {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  accentKey: 'amber' | 'green' | 'blue' | 'lavender';
}

const MEAL_META: Record<MealType, MealDisplayMeta> = {
  Breakfast: { label: 'Kahvaltı', icon: 'sunny-outline', accentKey: 'amber' },
  Lunch: { label: 'Öğle Yemeği', icon: 'partly-sunny-outline', accentKey: 'green' },
  Dinner: { label: 'Akşam Yemeği', icon: 'moon-outline', accentKey: 'blue' },
  Other: { label: 'Ara Öğün / Diğer', icon: 'cafe-outline', accentKey: 'lavender' },
};

const SPARKLINE_WIDTH = 116;
const SPARKLINE_HEIGHT = 28;

function formatGram(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

function formatKcal(value: number): string {
  return `${Math.round(value)}`;
}

function getMacroPercentages(protein: number, carbs: number, fat: number) {
  const proteinKcal = Math.max(0, protein) * 4;
  const carbsKcal = Math.max(0, carbs) * 4;
  const fatKcal = Math.max(0, fat) * 9;
  const total = proteinKcal + carbsKcal + fatKcal;
  if (total <= 0) {
    return { proteinPct: 0, carbsPct: 0, fatPct: 0, hasData: false };
  }
  return {
    proteinPct: (proteinKcal / total) * 100,
    carbsPct: (carbsKcal / total) * 100,
    fatPct: (fatKcal / total) * 100,
    hasData: true,
  };
}

function getThresholdStyleColors(status: ThresholdStatus, colors: ThemeColors) {
  if (status === 'green') {
    return { fg: colors.pastel.green, bg: colors.pastel.greenBg };
  }
  if (status === 'amber') {
    return { fg: colors.pastel.amber, bg: colors.pastel.amberBg };
  }
  if (status === 'red') {
    return { fg: colors.pastel.rose, bg: colors.pastel.roseBg };
  }
  return { fg: colors.textMuted, bg: colors.surfaceSubtle };
}

function getKcalDeltaColor(
  delta: number | null,
  target: number,
  colors: ThemeColors
): string {
  if (delta === null || target <= 0) return colors.textMuted;
  const absRatio = Math.abs(delta) / target;
  if (absRatio <= 0.1) return colors.pastel.green;
  if (absRatio <= 0.2) return colors.pastel.amber;
  return colors.pastel.rose;
}

interface KcalSparklineProps {
  points: readonly RollingKcalPoint[];
  target: number;
  colors: ThemeColors;
}

const KcalSparkline: React.FC<KcalSparklineProps> = ({ points, target, colors }) => {
  const padX = 4;
  const padY = 4;
  const innerW = SPARKLINE_WIDTH - padX * 2;
  const innerH = SPARKLINE_HEIGHT - padY * 2;

  const validValues = points
    .map(p => p.rollingAvgKcal)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  if (validValues.length === 0) {
    return (
      <Svg width={SPARKLINE_WIDTH} height={SPARKLINE_HEIGHT}>
        <Line
          x1={padX}
          y1={SPARKLINE_HEIGHT / 2}
          x2={SPARKLINE_WIDTH - padX}
          y2={SPARKLINE_HEIGHT / 2}
          stroke={colors.borderDark}
          strokeWidth={1}
          strokeDasharray="3,3"
        />
      </Svg>
    );
  }

  let minVal = Math.min(...validValues, target);
  let maxVal = Math.max(...validValues, target);
  if (maxVal - minVal < 200) {
    const mid = (minVal + maxVal) / 2;
    minVal = mid - 100;
    maxVal = mid + 100;
  }
  const span = maxVal - minVal;
  const denom = Math.max(1, points.length - 1);

  const toX = (idx: number) => padX + (idx / denom) * innerW;
  const toY = (val: number) => padY + (1 - (val - minVal) / span) * innerH;

  const targetY = toY(target);

  const segments: Array<Array<{ x: number; y: number }>> = [];
  let currentSegment: Array<{ x: number; y: number }> = [];
  let lastPoint: { x: number; y: number } | null = null;

  points.forEach((pt, idx) => {
    if (pt.rollingAvgKcal === null || !Number.isFinite(pt.rollingAvgKcal)) {
      if (currentSegment.length > 0) {
        segments.push(currentSegment);
        currentSegment = [];
      }
      return;
    }
    const coord = { x: toX(idx), y: toY(pt.rollingAvgKcal) };
    currentSegment.push(coord);
    lastPoint = coord;
  });

  if (currentSegment.length > 0) {
    segments.push(currentSegment);
  }

  return (
    <Svg width={SPARKLINE_WIDTH} height={SPARKLINE_HEIGHT}>
      <Line
        x1={padX}
        y1={targetY}
        x2={SPARKLINE_WIDTH - padX}
        y2={targetY}
        stroke={colors.borderDark}
        strokeWidth={1}
        strokeDasharray="3,3"
      />
      {segments.map((seg, segIdx) =>
        seg.length >= 2 ? (
          <Polyline
            key={`seg_${segIdx}`}
            points={seg.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke={colors.pastel.cyan}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <Circle
            key={`pt_${segIdx}`}
            cx={seg[0].x}
            cy={seg[0].y}
            r={2}
            fill={colors.pastel.cyan}
          />
        )
      )}
      {lastPoint ? (
        <Circle
          cx={(lastPoint as { x: number; y: number }).x}
          cy={(lastPoint as { x: number; y: number }).y}
          r={2.5}
          fill={colors.pastel.cyan}
        />
      ) : null}
    </Svg>
  );
};

interface ConfirmSessionState {
  visible: boolean;
  sessionKey: string;
  phase: ConfirmSheetPhase;
  items: ConfirmItem[];
  error: TurkishErrorCopy | null;
  rawText: string;
  draftRecordId?: string;
}

interface UndoSnackbarState {
  id: string;
  phase: 'active' | 'undoing' | 'error';
  message: string;
  detail?: string;
  actionLabel: 'Geri al' | 'Tümünü geri al';
  record: SingleDeleteUndoRecord | SessionSaveUndoRecord;
  expiresAt: number;
  durationMs: number;
}

export const NutritionTab: React.FC<NutritionTabProps> = ({
  client = fatSecretClient,
  date,
  dailyKcalTarget = DEFAULT_DAILY_KCAL_TARGET,
  bodyWeightKg,
  onOpenNutritionSettings,
}) => {
  const { mode, colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors, mode), [colors, mode]);

  // F-11: Live local date state so crossing midnight updates cleanly on foreground/refresh
  const [todayDate, setTodayDate] = useState<string>(() => getTodayDateString());
  const targetDate = date ?? todayDate;
  const isToday = targetDate === todayDate;

  const store = useMemo(() => getNutritionStoreForClient(client), [client]);
  const cachedClient = useMemo(() => store.asCachedClient(), [store]);

  // Runtime connection resolution state (empty state when no connection resolves)
  const usesRuntimeConnection = client === fatSecretClient;
  const [connectionState, setConnectionState] = useState<
    'checking' | 'configured' | 'unconfigured'
  >(usesRuntimeConnection ? 'checking' : 'configured');
  const [connectionVersion, setConnectionVersion] = useState(0);
  const activeConnectionSigRef = useRef<string | null>(null);

  // Optional stored bodyweight from app settings (never invented if absent)
  const [storedBodyWeightKg, setStoredBodyWeightKg] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (bodyWeightKg !== undefined) return;
    let active = true;
    getAppSettings()
      .then(settings => {
        if (!active) return;
        const w = settings.bodyWeightKg;
        setStoredBodyWeightKg(
          typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : undefined
        );
      })
      .catch(() => {
        // Ignore settings read failure; never invent bodyweight.
      });
    return () => {
      active = false;
    };
  }, [bodyWeightKg]);
  const resolvedBodyWeightKg =
    typeof bodyWeightKg === 'number' && Number.isFinite(bodyWeightKg) && bodyWeightKg > 0
      ? bodyWeightKg
      : storedBodyWeightKg;

  // Diary state (backed by nutritionStore with stale offline fallback)
  const [diary, setDiary] = useState<DiaryDay | null>(null);
  const [yesterdayDiary, setYesterdayDiary] = useState<DiaryDay | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [isShowingCachedDiary, setIsShowingCachedDiary] = useState<boolean>(false);
  const [isLoadingDiary, setIsLoadingDiary] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [diaryError, setDiaryError] = useState<string | null>(null);
  const diaryReqIdRef = useRef(0);
  const diaryRef = useRef<DiaryDay | null>(null);
  diaryRef.current = diary;

  // Composer & confirm-sheet state
  const [selectedMeal, setSelectedMeal] = useState<MealType>(() =>
    getDefaultMealForLocalTime()
  );
  const mealManuallySelectedRef = useRef(false);
  const [composerText, setComposerText] = useState<string>('');
  const [confirmSession, setConfirmSession] = useState<ConfirmSessionState>({
    visible: false,
    sessionKey: '',
    phase: 'REVIEWING',
    items: [],
    error: null,
    rawText: '',
  });
  const resolveReqIdRef = useRef(0);
  const scrollViewRef = useRef<ScrollView | null>(null);
  const composerInputRef = useRef<TextInput | null>(null);

  // Offline queue & quiet confirmation toast state
  const [offlineQueue, setOfflineQueue] = useState<OfflineQueueRecord[]>([]);
  const [isFlushingQueue, setIsFlushingQueue] = useState<boolean>(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Round 3: per-row delete state, delete confirmation, edit modal, cached recents & undo snackbar
  const [rowMutationStates, setRowMutationStates] = useState<Record<string, EntryRowMutationState>>({});
  const [pendingDeleteEntry, setPendingDeleteEntry] = useState<DiaryEntry | null>(null);
  const [editingEntry, setEditingEntry] = useState<DiaryEntry | null>(null);
  const [recentFoods, setRecentFoods] = useState<RecentFrequentFood[]>([]);
  const [undoSnackbar, setUndoSnackbar] = useState<UndoSnackbarState | null>(null);
  const [undoRemainingMs, setUndoRemainingMs] = useState<number>(0);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoSnackbarRef = useRef<UndoSnackbarState | null>(null);
  undoSnackbarRef.current = undoSnackbar;

  // 14-day collapsible analytics state (closed by default) & detailed modal
  const [isAnalyticsOpen, setIsAnalyticsOpen] = useState<boolean>(false);
  const [analyticsWindow, setAnalyticsWindow] = useState<DaysWindowResult | null>(null);
  const [isLoadingAnalytics, setIsLoadingAnalytics] = useState<boolean>(false);
  const [showDetailedAnalytics, setShowDetailedAnalytics] = useState<boolean>(false);
  const analyticsReqIdRef = useRef(0);
  const isAnalyticsOpenRef = useRef(false);
  isAnalyticsOpenRef.current = isAnalyticsOpen;
  const analyticsWindowRef = useRef<DaysWindowResult | null>(null);
  analyticsWindowRef.current = analyticsWindow;

  const showToast = useCallback((message: string) => {
    setStatusToast(message);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setStatusToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  const dismissUndoSnackbar = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoSnackbar(null);
    setUndoRemainingMs(0);
  }, []);

  const showUndoSnackbar = useCallback(
    (params: {
      message: string;
      actionLabel: 'Geri al' | 'Tümünü geri al';
      record: SingleDeleteUndoRecord | SessionSaveUndoRecord;
      durationMs: number;
    }) => {
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      const now = Date.now();
      const expiresAt = params.record.expiresAt;
      const effectiveDuration = Math.max(1000, params.durationMs);
      const remaining = Math.max(0, expiresAt - now);
      const id = params.record.kind + '_' + now;
      setUndoRemainingMs(remaining > 0 ? remaining : effectiveDuration);
      setUndoSnackbar({
        id,
        phase: 'active',
        message: params.message,
        actionLabel: params.actionLabel,
        record: params.record,
        expiresAt,
        durationMs: effectiveDuration,
      });
      undoTimerRef.current = setTimeout(() => {
        setUndoSnackbar(prev => (prev?.id === id && prev.phase === 'active' ? null : prev));
        undoTimerRef.current = null;
      }, Math.max(0, remaining) + 60);
    },
    []
  );

  const showUndoErrorInToast = useCallback(
    (activeId: string, detail?: string) => {
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
        undoTimerRef.current = null;
      }
      setUndoRemainingMs(0);
      setUndoSnackbar(prev =>
        prev && prev.id === activeId
          ? {
              ...prev,
              phase: 'error',
              message: 'Geri alınamadı',
              detail,
            }
          : prev
      );
      undoTimerRef.current = setTimeout(() => {
        setUndoSnackbar(prev => (prev?.id === activeId ? null : prev));
        undoTimerRef.current = null;
      }, 4500);
    },
    []
  );

  useEffect(() => {
    if (!undoSnackbar || undoSnackbar.phase !== 'active') {
      return;
    }
    const activeId = undoSnackbar.id;
    const expiresAt = undoSnackbar.expiresAt;
    const tick = () => {
      const left = Math.max(0, expiresAt - Date.now());
      setUndoRemainingMs(left);
      if (left <= 0) {
        setUndoSnackbar(prev => (prev?.id === activeId && prev.phase === 'active' ? null : prev));
      }
    };
    tick();
    const interval = setInterval(tick, 100);
    return () => clearInterval(interval);
  }, [undoSnackbar]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  const checkRuntimeConnection = useCallback(async () => {
    if (!usesRuntimeConnection) {
      setConnectionState('configured');
      return;
    }

    const [hasCreds, useProxy, resolvedProxy] = await Promise.all([
      hasFatSecretCredentials(),
      loadUseProxyMode(),
      resolveNutritionConnection(),
    ]);

    let nextSig: string | null = null;
    if (useProxy && resolvedProxy) {
      nextSig = `proxy|${resolvedProxy.source}|${resolvedProxy.proxyUrl}|${resolvedProxy.updatedAt}`;
    } else if (hasCreds) {
      nextSig = 'direct|fatsecret';
    }

    if (!nextSig) {
      activeConnectionSigRef.current = null;
      setConnectionState('unconfigured');
      setIsLoadingDiary(false);
      setIsRefreshing(false);
      setDiaryError(null);
      return;
    }

    const prevSig = activeConnectionSigRef.current;
    activeConnectionSigRef.current = nextSig;
    setConnectionState('configured');

    if (prevSig !== null && prevSig !== nextSig) {
      store.clearMemoryCache();
      setConnectionVersion(v => v + 1);
    } else if (prevSig === null) {
      setConnectionVersion(v => v + 1);
    }
  }, [usesRuntimeConnection, store]);

  useEffect(() => {
    checkRuntimeConnection();
    if (!usesRuntimeConnection) return;
    const unsubCreds = subscribeFatSecretCredentials(() => {
      checkRuntimeConnection();
    });
    const unsubProxy = subscribeNutritionConnection(() => {
      checkRuntimeConnection();
    });
    return () => {
      unsubCreds();
      unsubProxy();
    };
  }, [usesRuntimeConnection, checkRuntimeConnection]);

  const handleSelectMeal = useCallback((meal: MealType) => {
    mealManuallySelectedRef.current = true;
    setSelectedMeal(meal);
  }, []);

  const loadAnalytics = useCallback(
    async (forceRefresh = false, includePastDays = false) => {
      const reqId = ++analyticsReqIdRef.current;
      setIsLoadingAnalytics(true);
      try {
        const result = await store.getDaysWindow(targetDate, {
          days: 14,
          forceRefresh,
          includePastDays,
        });
        if (reqId !== analyticsReqIdRef.current) return;
        setAnalyticsWindow(result);
      } finally {
        if (reqId === analyticsReqIdRef.current) {
          setIsLoadingAnalytics(false);
        }
      }
    },
    [store, targetDate]
  );

  const loadDiary = useCallback(
    async (mode: 'initial' | 'refresh') => {
      const reqId = ++diaryReqIdRef.current;

      if (mode === 'initial') {
        const cached = await store.peekCachedDay(targetDate);
        if (reqId !== diaryReqIdRef.current) return;
        if (cached) {
          setDiary(cached.day);
          if (cached.lastSyncedAt > 0) {
            setLastSyncedAt(cached.lastSyncedAt);
          }
          setIsLoadingDiary(false);
        } else {
          setIsLoadingDiary(true);
        }
      } else {
        setIsRefreshing(true);
      }

      setDiaryError(null);

      // Silently prefetch yesterday's diary through store
      const yesterdayDate = getYesterdayDateString(targetDate);
      store
        .getDay(yesterdayDate)
        .then(yRes => {
          if (reqId === diaryReqIdRef.current) {
            setYesterdayDiary(yRes.day);
          }
        })
        .catch(() => {
          // Suppress errors for yesterday prefetch per UI spec §5.2
        });

      try {
        const result = await store.getDay(targetDate, {
          forceRefresh: mode === 'refresh',
        });
        if (reqId !== diaryReqIdRef.current) return;
        setDiary(result.day);
        if (result.lastSyncedAt > 0) {
          setLastSyncedAt(result.lastSyncedAt);
        }
        setIsShowingCachedDiary(result.stale);
        setDiaryError(null);
      } catch (err: unknown) {
        if (reqId !== diaryReqIdRef.current) return;
        if (err instanceof FatSecretClientError && err.code === 'CONFIG_ERROR') {
          setConnectionState('unconfigured');
          setDiaryError(null);
          return;
        }
        const copy = mapFatSecretErrorToTurkish(err);
        const existingForDate =
          diaryRef.current &&
          diaryRef.current.date === targetDate &&
          diaryRef.current.verificationStatus !== 'unverified'
            ? diaryRef.current
            : null;
        if (existingForDate) {
          // Serve stale cache quietly with "çevrimdışı veri" chip rather than error screen
          setIsShowingCachedDiary(true);
          setDiaryError(null);
        } else {
          setDiaryError(`${copy.title}. ${copy.body}`);
        }
      } finally {
        if (reqId === diaryReqIdRef.current) {
          setIsLoadingDiary(false);
          setIsRefreshing(false);
        }
      }
    },
    [store, targetDate]
  );

  const flushQueue = useCallback(async () => {
    if (isFlushingQueue || connectionState !== 'configured') return;
    setIsFlushingQueue(true);
    try {
      const result = await flushOfflineResolvedQueue(client);
      setOfflineQueue(result.remainingRecords);
      if (result.flushedEntries > 0) {
        showToast(`Bekleyen ${result.flushedEntries} kayıt FatSecret'a gönderildi`);
        if (result.affectedDates.includes(targetDate)) {
          loadDiary('refresh');
        }
        if (isAnalyticsOpenRef.current || analyticsWindowRef.current !== null) {
          loadAnalytics(false, false);
        }
      }
    } finally {
      setIsFlushingQueue(false);
    }
  }, [isFlushingQueue, connectionState, client, targetDate, loadDiary, loadAnalytics, showToast]);

  useEffect(() => {
    if (connectionState !== 'configured') return;
    loadDiary(connectionVersion > 1 ? 'refresh' : 'initial');
    readOfflineQueue().then(records => {
      setOfflineQueue(records);
      if (records.some(r => r.kind === 'resolved_batch')) {
        flushQueue();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetDate, client, connectionState, connectionVersion]);

  // AppState foreground listener: handle midnight date rollover (F-11), refresh diary & analytics, flush offline queue
  useEffect(() => {
    const onAppStateChange = (nextState: AppStateStatus) => {
      if (nextState !== 'active') return;
      const freshToday = getTodayDateString();
      if (freshToday !== todayDate) {
        setTodayDate(freshToday);
      }
      if (!mealManuallySelectedRef.current) {
        setSelectedMeal(getDefaultMealForLocalTime());
      }
      if (connectionState !== 'configured') return;
      loadDiary('initial');
      if (isAnalyticsOpenRef.current || analyticsWindowRef.current !== null) {
        loadAnalytics(false, false);
      }
      readOfflineQueue().then(records => {
        setOfflineQueue(records);
        if (records.some(r => r.kind === 'resolved_batch')) {
          flushQueue();
        }
      });
    };

    const sub = AppState.addEventListener('change', onAppStateChange);
    return () => sub.remove();
  }, [todayDate, connectionState, loadDiary, loadAnalytics, flushQueue]);

  const refreshRecentFoodsFromCache = useCallback(async () => {
    try {
      const items = await readRecentFrequentFoodsFromCache(store, targetDate, {
        days: 14,
        limit: 8,
        todayDate,
      });
      setRecentFoods(items);
    } catch {
      // Never block UI on cache read failure
    }
  }, [store, targetDate, todayDate]);

  // Warm-load cached 14-day analytics & recent/frequent chips from nutritionStore with ZERO network calls
  useEffect(() => {
    let active = true;
    analyticsReqIdRef.current += 1;
    setAnalyticsWindow(null);
    setIsLoadingAnalytics(false);

    if (connectionState !== 'configured') {
      setRecentFoods([]);
      return () => {
        active = false;
      };
    }

    store.readCachedWindow(targetDate, { days: 14 }).then(cached => {
      if (active && cached) {
        setAnalyticsWindow(cached);
      }
    });

    readRecentFrequentFoodsFromCache(store, targetDate, {
      days: 14,
      limit: 8,
      todayDate,
    })
      .then(items => {
        if (active) {
          setRecentFoods(items);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [targetDate, todayDate, store, connectionState]);

  // Keep cached recent/frequent chips in sync whenever diary or analyticsWindow updates (still 0 network calls)
  useEffect(() => {
    if (connectionState !== 'configured') return;
    refreshRecentFoodsFromCache();
  }, [connectionState, diary, analyticsWindow, refreshRecentFoodsFromCache]);

  const handleToggleAnalytics = useCallback(() => {
    setIsAnalyticsOpen(prev => {
      const next = !prev;
      // Always refresh the analytics window on card expand so stale/invalidated days are fetched.
      if (next && !isLoadingAnalytics) {
        loadAnalytics(false, false);
      }
      return next;
    });
  }, [isLoadingAnalytics, loadAnalytics]);

  const analytics = useMemo(() => {
    if (!analyticsWindow) return null;
    return computeNutritionAnalytics(analyticsWindow, {
      dailyKcalTarget,
      bodyWeightKg: resolvedBodyWeightKg,
      todayDate,
    });
  }, [analyticsWindow, dailyKcalTarget, resolvedBodyWeightKg, todayDate]);

  // --- Resolve & Confirm-Sheet Handlers ---

  const startResolveFlow = useCallback(
    async (rawInput: string, draftRecordId?: string) => {
      const trimmed = rawInput.trim();
      if (trimmed.length < 2) return;

      const parsed = parseMealInput(trimmed);
      if (parsed.length === 0) return;

      const reqId = ++resolveReqIdRef.current;
      const sessionKey = generateIdempotencyKey();

      setConfirmSession({
        visible: true,
        sessionKey,
        phase: 'PARSING_AND_RESOLVING',
        items: [],
        error: null,
        rawText: trimmed,
        draftRecordId,
      });

      try {
        const prefsMap = await readFoodPreferences();
        const items = await resolveMealInput(trimmed, cachedClient, {
          prefsMap,
        });
        if (reqId !== resolveReqIdRef.current) return;

        if (draftRecordId) {
          const nextQueue = await removeOfflineQueueRecord(draftRecordId);
          setOfflineQueue(nextQueue);
        }

        setConfirmSession({
          visible: true,
          sessionKey,
          phase: 'REVIEWING',
          items,
          error: null,
          rawText: trimmed,
        });
      } catch (err) {
        if (reqId !== resolveReqIdRef.current) return;
        setConfirmSession({
          visible: true,
          sessionKey,
          phase: 'PROXY_ERROR',
          items: [],
          error: mapFatSecretErrorToTurkish(err),
          rawText: trimmed,
          draftRecordId,
        });
      }
    },
    [cachedClient]
  );

  const handleCopyYesterday = useCallback(() => {
    const entries = yesterdayDiary?.meals[selectedMeal] ?? [];
    if (entries.length === 0) return;

    const sessionKey = generateIdempotencyKey();
    const items = buildConfirmItemsFromDiaryEntries(entries, selectedMeal);
    setConfirmSession({
      visible: true,
      sessionKey,
      phase: 'REVIEWING',
      items,
      error: null,
      rawText: '',
    });
  }, [yesterdayDiary, selectedMeal]);

  const handleDiaryUpdated = useCallback(
    (freshDiary: DiaryDay) => {
      setDiary(freshDiary);
      setLastSyncedAt(Date.now());
      setIsShowingCachedDiary(false);
      setDiaryError(null);
      if (isAnalyticsOpenRef.current || analyticsWindowRef.current !== null) {
        loadAnalytics(false, false);
      }
    },
    [loadAnalytics]
  );

  const syncAfterMutation = useCallback(
    async (freshDay: DiaryDay | null) => {
      if (freshDay) {
        setDiary(freshDay);
        setLastSyncedAt(Date.now());
        setIsShowingCachedDiary(false);
        setDiaryError(null);
      }
      const cachedWin = await store.readCachedWindow(targetDate, { days: 14 });
      if (cachedWin) {
        setAnalyticsWindow(cachedWin);
      } else {
        setAnalyticsWindow(null);
      }
      await refreshRecentFoodsFromCache();
      if (isAnalyticsOpenRef.current) {
        loadAnalytics(false, false);
      }
    },
    [store, targetDate, refreshRecentFoodsFromCache, loadAnalytics]
  );

  const handleConfirmComplete = useCallback(
    (summary: {
      writtenCount: number;
      skippedCount: number;
      writtenEntryIds: string[];
      diary: DiaryDay | null;
    }) => {
      setConfirmSession(prev => ({ ...prev, visible: false }));
      setComposerText('');

      if (summary.diary) {
        setDiary(summary.diary);
        setLastSyncedAt(Date.now());
        setIsShowingCachedDiary(false);
        setDiaryError(null);
      }

      if (summary.writtenEntryIds.length > 0) {
        const sessionUndoRecord = createSessionSaveUndoRecord(
          summary.writtenEntryIds,
          targetDate
        );
        const msg =
          summary.skippedCount > 0
            ? `${summary.writtenCount} öğe kaydedildi · ${summary.skippedCount} atlandı`
            : `${summary.writtenCount} öğe kaydedildi`;
        showUndoSnackbar({
          message: msg,
          actionLabel: summary.writtenEntryIds.length >= 2 ? 'Tümünü geri al' : 'Geri al',
          record: sessionUndoRecord,
          durationMs: UNDO_SESSION_WINDOW_MS,
        });
      } else if (summary.writtenCount > 0 && summary.skippedCount > 0) {
        showToast(`${summary.writtenCount} öğe kaydedildi · ${summary.skippedCount} atlandı`);
      } else if (summary.writtenCount > 0) {
        showToast(`${summary.writtenCount} öğe kaydedildi`);
      } else if (summary.skippedCount > 0) {
        showToast('Seçili öğeler zaten kayıtlıydı');
      }

      if (summary.writtenCount > 0) {
        refreshRecentFoodsFromCache();
        loadAnalytics(false, false);
      }
    },
    [targetDate, showUndoSnackbar, showToast, refreshRecentFoodsFromCache, loadAnalytics]
  );

  // --- Round 3 Handlers: Delete + Undo, Edit, Recent Chips ---

  const handleRequestDeleteEntry = useCallback((entry: DiaryEntry) => {
    setPendingDeleteEntry(entry);
  }, []);

  const handleConfirmDeleteEntry = useCallback(async () => {
    const target = pendingDeleteEntry;
    if (!target) return;
    setPendingDeleteEntry(null);

    const entryId = target.entryId;
    const result = await deleteDiaryEntry({
      entry: target,
      date: targetDate,
      client,
      store,
      onRowStateChange: (status, errorMessage) => {
        setRowMutationStates(prev => ({
          ...prev,
          [entryId]: { status, errorMessage },
        }));
      },
    });

    if (result.status === 'hata') {
      showToast(result.errorCopy?.title ?? 'Kayıt silinemedi');
      return;
    }

    if (result.day) {
      setRowMutationStates(prev => {
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
      await syncAfterMutation(result.day);
    } else if (result.refreshErrorCopy) {
      showToast(`Silindi · ${result.refreshErrorCopy.title}`);
      await syncAfterMutation(null);
    }

    if (result.undoRecord) {
      showUndoSnackbar({
        message: `${target.name} silindi`,
        actionLabel: 'Geri al',
        record: result.undoRecord,
        durationMs: UNDO_DELETE_WINDOW_MS,
      });
    }
  }, [pendingDeleteEntry, targetDate, client, store, showToast, syncAfterMutation, showUndoSnackbar]);

  const handleUndoSnackbarPress = useCallback(async () => {
    const active = undoSnackbarRef.current;
    if (!active || active.phase !== 'active') return;

    // Strict window check: if tapped after expiry, do nothing and do NOT fake it.
    if (!isUndoRecordActive(active.record)) {
      dismissUndoSnackbar();
      return;
    }

    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoSnackbar(prev => (prev && prev.id === active.id ? { ...prev, phase: 'undoing' } : prev));

    try {
      if (active.record.kind === 'single_delete') {
        const res = await undoDeletedEntry(active.record, client, { store });
        if (res.status === 'expired') {
          dismissUndoSnackbar();
          return;
        }
        if (res.status === 'restored') {
          dismissUndoSnackbar();
          await syncAfterMutation(res.day);
          showToast('Kayıt geri alındı');
        } else {
          const detail =
            res.errorCopy.title && res.errorCopy.title !== 'Kayıt geri alınamadı'
              ? res.errorCopy.title
              : undefined;
          showUndoErrorInToast(active.id, detail);
        }
        return;
      }

      // Confirm session undo ("Tümünü geri al") — deletes strictly session entry IDs
      const res = await undoConfirmSession(active.record, client, { store });
      if (res.status === 'expired') {
        dismissUndoSnackbar();
        return;
      }
      if (res.status === 'undone') {
        dismissUndoSnackbar();
        await syncAfterMutation(res.day);
        showToast(`${res.deletedEntryIds.length} kayıt geri alındı`);
      } else if (res.status === 'partial') {
        dismissUndoSnackbar();
        await syncAfterMutation(res.day);
        showToast(
          `${res.deletedEntryIds.length} kayıt geri alındı · ${res.failedEntryIds.length} silinemedi`
        );
      } else {
        showUndoErrorInToast(active.id);
      }
    } catch {
      showUndoErrorInToast(active.id);
    }
  }, [client, store, dismissUndoSnackbar, showUndoErrorInToast, syncAfterMutation, showToast]);

  const handleEditEntrySaved = useCallback(
    async (result: {
      edit: EditFoodEntryResponse;
      day: DiaryDay;
      amountLabel: string;
      entryName: string;
    }) => {
      setEditingEntry(null);
      await syncAfterMutation(result.day);
      showToast(`${result.entryName} güncellendi (${result.amountLabel})`);
    },
    [syncAfterMutation, showToast]
  );

  const handleSelectRecentFood = useCallback((item: RecentFrequentFood) => {
    // Prefills the composer only — still goes through the confirm sheet, never a silent write.
    setComposerText(prev => buildComposerTextWithRecentFood(prev, item));
    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
    setTimeout(() => {
      composerInputRef.current?.focus();
    }, 120);
  }, []);

  const handleConfirmDismiss = useCallback(
    (remainingFailedText: string | null) => {
      resolveReqIdRef.current += 1;
      setConfirmSession(prev => ({ ...prev, visible: false }));
      if (remainingFailedText !== null) {
        setComposerText(remainingFailedText);
        loadDiary('refresh');
        if (isAnalyticsOpenRef.current || analyticsWindowRef.current !== null) {
          loadAnalytics(false, false);
        }
      }
    },
    [loadDiary, loadAnalytics]
  );

  const handleQueueResolved = useCallback(
    async (payloads: QueuedResolvedPayload[], meal: MealType) => {
      const next = await enqueueResolvedBatch(targetDate, meal, payloads);
      setOfflineQueue(next);
      setConfirmSession(prev => ({ ...prev, visible: false }));
      setComposerText('');
      showToast(`İnternet yok — ${payloads.length} öğe sıraya alındı`);
    },
    [targetDate, showToast]
  );

  const handleSaveRawDraft = useCallback(
    async (rawText: string, meal: MealType) => {
      const next = await enqueueRawDraft(targetDate, meal, rawText);
      setOfflineQueue(next);
      setConfirmSession(prev => ({ ...prev, visible: false }));
      setComposerText('');
      showToast('İnternet yok — taslak olarak saklandı');
    },
    [targetDate, showToast]
  );

  const handleOpenDraft = useCallback(
    (draft: Extract<OfflineQueueRecord, { kind: 'raw_draft' }>) => {
      handleSelectMeal(draft.meal);
      setComposerText(draft.rawText);
      startResolveFlow(draft.rawText, draft.id);
    },
    [handleSelectMeal, startResolveFlow]
  );

  const handleDeleteQueueRecord = useCallback(async (recordId: string) => {
    const next = await removeOfflineQueueRecord(recordId);
    setOfflineQueue(next);
  }, []);

  const handleQuickAddForMeal = useCallback(
    (meal: MealType) => {
      handleSelectMeal(meal);
      scrollViewRef.current?.scrollTo({ y: 0, animated: true });
      setTimeout(() => {
        composerInputRef.current?.focus();
      }, 180);
    },
    [handleSelectMeal]
  );

  const handleRefresh = useCallback(() => {
    const freshToday = getTodayDateString();
    if (freshToday !== todayDate) {
      setTodayDate(freshToday);
    }
    if (connectionState !== 'configured') {
      checkRuntimeConnection();
      return;
    }
    loadDiary('refresh');
    flushQueue();
    if (isAnalyticsOpen || analyticsWindow !== null) {
      // Explicit pull-to-refresh must refetch past days as well.
      loadAnalytics(true, true);
    }
  }, [
    todayDate,
    connectionState,
    checkRuntimeConnection,
    loadDiary,
    flushQueue,
    loadAnalytics,
    isAnalyticsOpen,
    analyticsWindow,
  ]);

  const totals = diary?.totals ?? { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const macroPct = useMemo(
    () => getMacroPercentages(totals.protein, totals.carbs, totals.fat),
    [totals.protein, totals.carbs, totals.fat]
  );

  const nonEmptyMeals = useMemo(() => {
    if (!diary) return [];
    return MEAL_ORDER.filter(meal => (diary.meals[meal]?.length ?? 0) > 0);
  }, [diary]);

  const isDiaryUnverified =
    (Boolean(diaryError) && !diary) || diary?.verificationStatus === 'unverified';

  const yesterdaySelectedMealEntries = yesterdayDiary?.meals[selectedMeal] ?? [];
  const todaySelectedMealCount = diary?.meals[selectedMeal]?.length ?? 0;

  const renderAnalyticsCard = () => {
    const fibreTone = getThresholdStyleColors(analytics?.fibre7d.status ?? 'none', colors);
    const sodiumTone = getThresholdStyleColors(analytics?.sodium7d.status ?? 'none', colors);
    const deltaColor = getKcalDeltaColor(
      analytics?.kcalDeltaFromTarget ?? null,
      analytics?.dailyKcalTarget ?? dailyKcalTarget,
      colors
    );
    const deltaLabel =
      analytics?.kcalDeltaFromTarget === null || analytics?.kcalDeltaFromTarget === undefined
        ? null
        : analytics.kcalDeltaFromTarget === 0
          ? 'Hedefte'
          : `${analytics.kcalDeltaFromTarget > 0 ? '+' : ''}${analytics.kcalDeltaFromTarget}`;
    const unverifiedSummary =
      analytics && analytics.missingDays > 0
        ? formatUnverifiedDaysSummary(analytics.totalDays, analytics.missingDays)
        : null;

    return (
      <View style={styles.analyticsCard}>
        <View style={styles.analyticsHeader}>
          <TouchableOpacity
            style={styles.analyticsHeaderToggle}
            onPress={handleToggleAnalytics}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityState={{ expanded: isAnalyticsOpen }}
            accessibilityLabel="14 Günlük Analiz"
          >
            <View style={styles.analyticsHeaderLeft}>
              <Ionicons
                name="stats-chart-outline"
                size={14}
                color={colors.pastel.cyan}
                accessible={false}
                importantForAccessibility="no"
              />
              <Text style={styles.analyticsHeaderTitle}>14 Günlük Analiz</Text>
            </View>

            <View style={styles.analyticsHeaderRight}>
              {!isAnalyticsOpen ? (
                <Text style={styles.analyticsCollapsedHint} numberOfLines={1}>
                  {analytics?.currentAvgKcal !== null && analytics?.currentAvgKcal !== undefined
                    ? `7g ort. ${formatKcal(analytics.currentAvgKcal)} kcal`
                    : 'Özet'}
                </Text>
              ) : unverifiedSummary && analytics && analytics.loadedDays > 0 ? (
                <View style={styles.missingDaysPill}>
                  <Text style={styles.missingDaysPillText} numberOfLines={1}>
                    {unverifiedSummary}
                  </Text>
                </View>
              ) : null}
              <Ionicons
                name={isAnalyticsOpen ? 'chevron-up' : 'chevron-down'}
                size={15}
                color={colors.textMuted}
                accessible={false}
                importantForAccessibility="no"
              />
            </View>
          </TouchableOpacity>

          {isAnalyticsOpen ? (
            isLoadingAnalytics ? (
              <ActivityIndicator size="small" color={colors.pastel.cyan} />
            ) : (
              <TouchableOpacity
                onPress={() => loadAnalytics(true, true)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel="Analizi yenile"
              >
                <Ionicons name="refresh-outline" size={14} color={colors.textMuted} />
              </TouchableOpacity>
            )
          ) : null}
        </View>

        {isAnalyticsOpen ? (
          <View style={styles.analyticsBody}>
            {isLoadingAnalytics && !analytics ? (
              <View style={styles.analyticsLoadingRow}>
                <ActivityIndicator size="small" color={colors.pastel.cyan} />
                <Text style={styles.analyticsMutedText}>14 günlük geçmiş yükleniyor...</Text>
              </View>
            ) : analytics && analytics.loadedDays === 0 && analytics.missingDays > 0 ? (
              <View style={styles.analyticsErrorRow}>
                <View style={styles.errorRow}>
                  <Ionicons name="cloud-offline-outline" size={15} color={colors.pastel.rose} />
                  <Text style={styles.analyticsErrorText}>
                    {unverifiedSummary ?? 'Bu gün doğrulanamadı'}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.retryBtnSmall}
                  onPress={() => loadAnalytics(true, true)}
                >
                  <Text style={styles.retryBtnSmallText}>Tekrar Dene</Text>
                </TouchableOpacity>
              </View>
            ) : analytics ? (
              <>
                {unverifiedSummary ? (
                  <View style={styles.unverifiedNoticeRow}>
                    <Ionicons
                      name="alert-circle-outline"
                      size={13}
                      color={colors.pastel.amber}
                      accessible={false}
                      importantForAccessibility="no"
                    />
                    <Text style={styles.unverifiedNoticeText}>
                      {unverifiedSummary} · doğrulanamayan günler ortalamaya katılmadı
                    </Text>
                  </View>
                ) : null}

                {/* 1. 14-day trend: 7-day rolling kcal sparkline + avg vs target */}
                <View style={styles.trendRow}>
                  <View style={styles.trendLeft}>
                    <Text style={styles.analyticsMicroLabel}>
                      7G ORT. KALORİ
                      {analytics.missingDays > 0
                        ? ` · ${analytics.loadedDays}/${analytics.totalDays} gün doğrulandı`
                        : ''}
                    </Text>
                    <View style={styles.trendValueRow}>
                      <Text style={styles.trendKcalValue}>
                        {analytics.currentAvgKcal !== null
                          ? formatKcal(analytics.currentAvgKcal)
                          : '—'}
                      </Text>
                      <Text style={styles.trendTargetText}>
                        / {formatKcal(analytics.dailyKcalTarget)} kcal
                      </Text>
                      {deltaLabel ? (
                        <Text style={[styles.trendDeltaText, { color: deltaColor }]}>
                          {deltaLabel}
                        </Text>
                      ) : null}
                    </View>
                  </View>

                  <KcalSparkline
                    points={analytics.trend}
                    target={analytics.dailyKcalTarget}
                    colors={colors}
                  />
                </View>

                {/* 2. 7-day average macro split bar + optional <1.2 g/kg protein flag */}
                <View style={styles.analyticsMacroBlock}>
                  <View style={styles.analyticsMacroBarTrack}>
                    {analytics.macros7d.hasData ? (
                      <>
                        {analytics.macros7d.proteinPct > 0 ? (
                          <View
                            style={[
                              styles.macroBarSegment,
                              {
                                flex: analytics.macros7d.proteinPct,
                                backgroundColor: colors.pastel.blue,
                              },
                            ]}
                          />
                        ) : null}
                        {analytics.macros7d.carbsPct > 0 ? (
                          <View
                            style={[
                              styles.macroBarSegment,
                              {
                                flex: analytics.macros7d.carbsPct,
                                backgroundColor: colors.pastel.amber,
                              },
                            ]}
                          />
                        ) : null}
                        {analytics.macros7d.fatPct > 0 ? (
                          <View
                            style={[
                              styles.macroBarSegment,
                              {
                                flex: analytics.macros7d.fatPct,
                                backgroundColor: colors.pastel.rose,
                              },
                            ]}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </View>

                  <View style={styles.analyticsMacroLegendRow}>
                    {analytics.macros7d.hasData ? (
                      <View style={styles.analyticsMacroLegendItems}>
                        <Text style={styles.analyticsMacroLegendText}>
                          <Text style={{ color: colors.pastel.blue, fontWeight: '700' }}>
                            P %{Math.round(analytics.macros7d.proteinPct)}
                          </Text>
                          {' '}({formatGram(analytics.macros7d.avgProteinG)}g)
                        </Text>
                        <Text style={styles.analyticsMacroLegendText}>
                          <Text style={{ color: colors.pastel.amber, fontWeight: '700' }}>
                            K %{Math.round(analytics.macros7d.carbsPct)}
                          </Text>
                          {' '}({formatGram(analytics.macros7d.avgCarbsG)}g)
                        </Text>
                        <Text style={styles.analyticsMacroLegendText}>
                          <Text style={{ color: colors.pastel.rose, fontWeight: '700' }}>
                            Y %{Math.round(analytics.macros7d.fatPct)}
                          </Text>
                          {' '}({formatGram(analytics.macros7d.avgFatG)}g)
                        </Text>
                      </View>
                    ) : (
                      <Text style={styles.analyticsMutedText}>7 günlük makro verisi yok</Text>
                    )}

                    {analytics.macros7d.isProteinLow &&
                    analytics.macros7d.proteinPerKg !== null ? (
                      <View style={styles.proteinFlagChip}>
                        <Text style={styles.proteinFlagText}>
                          P düşük ({analytics.macros7d.proteinPerKg.toFixed(1)} g/kg)
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                {/* 3. Two threshold chips: fibre (30g) & sodium (2300mg) */}
                <View style={styles.thresholdRow}>
                  <View
                    style={[styles.thresholdChip, { backgroundColor: fibreTone.bg }]}
                  >
                    <View style={styles.thresholdLeft}>
                      <View
                        style={[styles.thresholdDot, { backgroundColor: fibreTone.fg }]}
                      />
                      <Text style={[styles.thresholdLabel, { color: fibreTone.fg }]}>
                        Lif
                      </Text>
                    </View>
                    <Text style={[styles.thresholdValue, { color: fibreTone.fg }]}>
                      {analytics.fibre7d.avg !== null
                        ? `${formatGram(analytics.fibre7d.avg)} / ${analytics.fibre7d.target} g`
                        : `— / ${analytics.fibre7d.target} g`}
                    </Text>
                  </View>

                  <View
                    style={[styles.thresholdChip, { backgroundColor: sodiumTone.bg }]}
                  >
                    <View style={styles.thresholdLeft}>
                      <View
                        style={[styles.thresholdDot, { backgroundColor: sodiumTone.fg }]}
                      />
                      <Text style={[styles.thresholdLabel, { color: sodiumTone.fg }]}>
                        Sodyum
                      </Text>
                    </View>
                    <Text style={[styles.thresholdValue, { color: sodiumTone.fg }]}>
                      {analytics.sodium7d.avg !== null
                        ? `${Math.round(analytics.sodium7d.avg)} / ${analytics.sodium7d.target} mg`
                        : `— / ${analytics.sodium7d.target} mg`}
                    </Text>
                  </View>
                </View>

                {/* 4. En sık yenenler: top 5 foods by distinct days eaten */}
                <View style={styles.topFoodsBlock}>
                  <View style={styles.topFoodsHeader}>
                    <Text style={styles.analyticsMicroLabel}>EN SIK YENENLER</Text>
                    <Text style={styles.topFoodsHint}>Son 14 gün</Text>
                  </View>

                  {analytics.topFoods.length === 0 ? (
                    <Text style={styles.analyticsMutedText}>
                      Son 14 günde besin kaydı yok.
                    </Text>
                  ) : (
                    <View style={styles.topFoodsList}>
                      {analytics.topFoods.map((food, idx) => (
                        <View key={food.key} style={styles.topFoodRow}>
                          <Text style={styles.topFoodRank}>{idx + 1}.</Text>
                          <Text style={styles.topFoodName} numberOfLines={1}>
                            {food.name}
                          </Text>
                          <Text style={styles.topFoodDays}>{food.daysEaten} gün</Text>
                        </View>
                      ))}
                    </View>
                  )}
                </View>

                {/* Detailed full-screen analysis button */}
                <TouchableOpacity
                  style={styles.detailedAnalyticsBtn}
                  onPress={() => setShowDetailedAnalytics(true)}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel="Detaylı analiz ekranını aç"
                >
                  <Ionicons
                    name="analytics-outline"
                    size={14}
                    color={colors.pastel.cyan}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                  <Text style={styles.detailedAnalyticsBtnText}>Detaylı analiz</Text>
                  <Ionicons
                    name="chevron-forward"
                    size={14}
                    color={colors.textMuted}
                    accessible={false}
                    importantForAccessibility="no"
                  />
                </TouchableOpacity>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  const renderMealSection = (meal: MealType) => {
    const entries: DiaryEntry[] = diary?.meals[meal] ?? [];
    const mealTotals = computeMacroTotals(entries);
    const meta = MEAL_META[meal];
    const accentColor = colors.pastel[meta.accentKey];
    const accentBg = colors.pastel[`${meta.accentKey}Bg` as const];

    return (
      <View key={meal} style={styles.mealCard}>
        <View style={styles.mealHeader}>
          <View style={styles.mealHeaderLeft}>
            <View style={[styles.mealIconBadge, { backgroundColor: accentBg }]}>
              <Ionicons
                name={meta.icon}
                size={14}
                color={accentColor}
                accessible={false}
                importantForAccessibility="no"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.mealTitle}>{meta.label}</Text>
              <Text style={styles.mealSubtitle}>
                {entries.length} kayıt · P {formatGram(mealTotals.protein)}g · K{' '}
                {formatGram(mealTotals.carbs)}g · Y {formatGram(mealTotals.fat)}g
              </Text>
            </View>
          </View>

          <View style={styles.mealHeaderRight}>
            <TouchableOpacity
              style={styles.mealAddBtn}
              onPress={() => handleQuickAddForMeal(meal)}
              activeOpacity={0.75}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              accessibilityRole="button"
              accessibilityLabel={`${meta.label} öğününe besin ekle`}
            >
              <Text style={styles.mealAddBtnText}>+ Ekle</Text>
            </TouchableOpacity>
            <View style={styles.mealKcalPill}>
              <Text style={styles.mealKcalText}>{formatKcal(mealTotals.calories)} kcal</Text>
            </View>
          </View>
        </View>

        <View style={styles.mealEntriesList}>
          {entries.map((entry, idx) => {
            const isLast = idx === entries.length - 1;
            return (
              <DiaryEntryRow
                key={entry.entryId || `${meal}_${entry.foodId}_${idx}`}
                entry={entry}
                isLast={isLast}
                mutationState={rowMutationStates[entry.entryId]}
                onPressEdit={setEditingEntry}
                onRequestDelete={handleRequestDeleteEntry}
              />
            );
          })}
        </View>
      </View>
    );
  };

  return (
    <View style={styles.root}>
      <ScrollView
        ref={scrollViewRef}
        style={styles.container}
        contentContainerStyle={[
          styles.contentContainer,
          { paddingBottom: 108 + insets.bottom },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surfaceElevated}
          />
        }
      >
        {/* Top Header */}
        <View style={styles.headerRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Beslenme</Text>
            <Text style={styles.subtitle}>
              {isToday ? `Bugün · ${targetDate}` : targetDate}
              {connectionState === 'configured' && lastSyncedAt
                ? ` · son güncelleme ${formatLocalTimeHM(new Date(lastSyncedAt))}`
                : ''}
            </Text>
          </View>

          {connectionState === 'configured' && isShowingCachedDiary ? (
            <View style={styles.cachedBadge}>
              <Ionicons
                name="cloud-offline-outline"
                size={12}
                color={colors.pastel.amber}
                accessible={false}
                importantForAccessibility="no"
              />
              <Text style={styles.cachedBadgeText}>çevrimdışı veri</Text>
            </View>
          ) : null}
        </View>

        {connectionState === 'unconfigured' ? (
          <View style={styles.emptyConnectionCard}>
            <View style={styles.emptyConnectionIconWrap}>
              <Ionicons name="link-outline" size={24} color={colors.pastel.amber} />
            </View>
            <Text style={styles.emptyConnectionTitle}>FatSecret hesabı bağlı değil</Text>
            <Text style={styles.emptyConnectionSub}>
              Günlük beslenme verilerini görüntülemek ve öğün kaydetmek için Ayarlar&apos;dan
              FatSecret hesabınızı bağlayın.
            </Text>
            {onOpenNutritionSettings ? (
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={onOpenNutritionSettings}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel="FatSecret Hesabı ayarlarını aç"
              >
                <Ionicons name="settings-outline" size={14} color={colors.primaryText} />
                <Text style={styles.retryBtnText}>FatSecret&apos;a Bağlan</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : connectionState === 'checking' ? (
          <View style={styles.stateCard}>
            <ActivityIndicator size="small" color={colors.primary} />
            <Text style={styles.stateTitle}>Bağlantı kontrol ediliyor...</Text>
          </View>
        ) : (
          <>
            {/* Quiet status toast */}
            {statusToast ? (
              <View style={styles.toastBanner} accessibilityLiveRegion="polite">
                <Ionicons
                  name="checkmark-circle"
                  size={15}
                  color={colors.pastel.green}
                  accessible={false}
                  importantForAccessibility="no"
                />
                <Text style={styles.toastText}>{statusToast}</Text>
              </View>
            ) : null}

            {/* Daily Macro Summary Card */}
            <View style={styles.summaryCard}>
              <View style={styles.summaryTopRow}>
                <View>
                  <Text style={styles.summaryLabel}>GÜNLÜK TOPLAM</Text>
                  <View style={styles.calorieRow}>
                    <Text style={styles.calorieValue}>
                      {isDiaryUnverified ? '—' : formatKcal(totals.calories)}
                    </Text>
                    <Text style={styles.calorieUnit}>kcal</Text>
                  </View>
                </View>

                <View style={styles.entryCountBadge}>
                  <Text style={styles.entryCountValue}>
                    {isDiaryUnverified ? '—' : diary?.entries.length ?? 0}
                  </Text>
                  <Text style={styles.entryCountLabel}>
                    {isDiaryUnverified ? 'doğrulanamadı' : 'kayıt'}
                  </Text>
                </View>
              </View>

              {/* Macro Proportion Bar (F-14: flex proportions instead of % width + gap) */}
              <View style={styles.macroBarTrack}>
                {macroPct.hasData && !isDiaryUnverified ? (
                  <>
                    {macroPct.proteinPct > 0 ? (
                      <View
                        style={[
                          styles.macroBarSegment,
                          {
                            flex: macroPct.proteinPct,
                            backgroundColor: colors.pastel.blue,
                          },
                        ]}
                      />
                    ) : null}
                    {macroPct.carbsPct > 0 ? (
                      <View
                        style={[
                          styles.macroBarSegment,
                          {
                            flex: macroPct.carbsPct,
                            backgroundColor: colors.pastel.amber,
                          },
                        ]}
                      />
                    ) : null}
                    {macroPct.fatPct > 0 ? (
                      <View
                        style={[
                          styles.macroBarSegment,
                          {
                            flex: macroPct.fatPct,
                            backgroundColor: colors.pastel.rose,
                          },
                        ]}
                      />
                    ) : null}
                  </>
                ) : null}
              </View>

              {/* 3-Column Macro Grid */}
              <View style={styles.macroGrid}>
                <View style={[styles.macroBox, { backgroundColor: colors.pastel.blueBg }]}>
                  <Text style={[styles.macroBoxLabel, { color: colors.pastel.blue }]}>Protein</Text>
                  <Text style={styles.macroBoxValue}>
                    {isDiaryUnverified ? '—' : `${formatGram(totals.protein)} g`}
                  </Text>
                </View>

                <View style={[styles.macroBox, { backgroundColor: colors.pastel.amberBg }]}>
                  <Text style={[styles.macroBoxLabel, { color: colors.pastel.amber }]}>
                    Karbonhidrat
                  </Text>
                  <Text style={styles.macroBoxValue}>
                    {isDiaryUnverified ? '—' : `${formatGram(totals.carbs)} g`}
                  </Text>
                </View>

                <View style={[styles.macroBox, { backgroundColor: colors.pastel.roseBg }]}>
                  <Text style={[styles.macroBoxLabel, { color: colors.pastel.rose }]}>Yağ</Text>
                  <Text style={styles.macroBoxValue}>
                    {isDiaryUnverified ? '—' : `${formatGram(totals.fat)} g`}
                  </Text>
                </View>
              </View>
            </View>

            {/* Recent & Frequent Foods Row (Zero network calls — cached 14-day window) */}
            <RecentFoodsRow items={recentFoods} onSelectFood={handleSelectRecentFood} />

            {/* Free-Text Meal Composer + Always-Visible Meal Selector + Conditional "Dünün aynısı" */}
            <FoodLogComposer
              selectedMeal={selectedMeal}
              onSelectMeal={handleSelectMeal}
              text={composerText}
              onChangeText={setComposerText}
              onSubmit={() => startResolveFlow(composerText)}
              isResolving={
                confirmSession.visible && confirmSession.phase === 'PARSING_AND_RESOLVING'
              }
              yesterdayMealEntries={yesterdaySelectedMealEntries}
              todayMealEntryCount={todaySelectedMealCount}
              onCopyYesterday={handleCopyYesterday}
              inputRef={composerInputRef}
            />

            {/* Collapsible 14-Day Nutrition Analytics Card (closed by default) */}
            {renderAnalyticsCard()}

            {/* Offline Queue / Draft Banner */}
            <FoodLogQueueBanner
              records={offlineQueue}
              isFlushing={isFlushingQueue}
              onRetryFlush={flushQueue}
              onOpenDraft={handleOpenDraft}
              onDeleteRecord={handleDeleteQueueRecord}
            />

            {/* Today's Diary Grouped by Meal */}
            <View style={styles.sectionBlock}>
              <View style={styles.sectionHeaderRow}>
                <Text style={styles.sectionTitle}>Bugünün Öğünleri</Text>
                <Text style={styles.sectionHint}>Düzenle: dokun · Sil: çöp simgesi / kaydır</Text>
              </View>

              {/* Subtle offline notice when proxy is unreachable but cached diary is intact */}
              {isShowingCachedDiary && diaryError ? (
                <View style={styles.errorCardCompact}>
                  <View style={styles.errorRow}>
                    <Ionicons
                      name="cloud-offline-outline"
                      size={15}
                      color={colors.pastel.amber}
                      accessible={false}
                      importantForAccessibility="no"
                    />
                    <Text style={styles.cachedNoticeText}>
                      {diaryError} · Önbellekteki günlük gösteriliyor.
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.retryBtnSmall}
                    onPress={() => loadDiary('refresh')}
                  >
                    <Text style={styles.retryBtnSmallText}>Yenile</Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {isLoadingDiary && !diary ? (
                <View style={styles.stateCard}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.stateTitle}>Günlük veriler yükleniyor...</Text>
                  <Text style={styles.stateSub}>FatSecret verileri alınıyor.</Text>
                </View>
              ) : isDiaryUnverified ? (
                <View style={styles.errorCard}>
                  <View style={styles.errorIconWrap}>
                    <Ionicons name="cloud-offline-outline" size={22} color={colors.pastel.rose} />
                  </View>
                  <Text style={styles.errorTitle}>Bu gün doğrulanamadı</Text>
                  <Text style={styles.errorMessage}>
                    {diaryError ??
                      'FatSecret yanıtı doğrulanamadı. Boş gün olarak kaydedilmedi; lütfen tekrar deneyin.'}
                  </Text>
                  <TouchableOpacity
                    style={styles.retryBtn}
                    onPress={() => loadDiary('refresh')}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="refresh" size={14} color={colors.primaryText} />
                    <Text style={styles.retryBtnText}>Tekrar Dene</Text>
                  </TouchableOpacity>
                </View>
              ) : nonEmptyMeals.length === 0 ? (
                <View style={styles.stateCard}>
                  <Ionicons name="restaurant-outline" size={24} color={colors.textMuted} />
                  <Text style={styles.stateTitle}>Bugün henüz besin kaydı yok</Text>
                  <Text style={styles.stateSub}>
                    Yukarıya yediklerini yaz veya dünün öğününü tek dokunuşla kopyala.
                  </Text>
                </View>
              ) : (
                <View style={styles.mealsList}>{nonEmptyMeals.map(renderMealSection)}</View>
              )}
            </View>
          </>
        )}
      </ScrollView>

      {/* Confirm-and-Log Bottom Sheet */}
      <FoodLogConfirmModal
        visible={confirmSession.visible}
        sessionKey={confirmSession.sessionKey}
        date={targetDate}
        isToday={isToday}
        meal={selectedMeal}
        onChangeMeal={handleSelectMeal}
        rawText={confirmSession.rawText}
        initialPhase={confirmSession.phase}
        initialItems={confirmSession.items}
        initialError={confirmSession.error}
        client={client}
        onRetryResolve={() =>
          startResolveFlow(confirmSession.rawText, confirmSession.draftRecordId)
        }
        onDiaryUpdated={handleDiaryUpdated}
        onComplete={handleConfirmComplete}
        onDismiss={handleConfirmDismiss}
        onQueueResolved={handleQueueResolved}
        onSaveRawDraft={handleSaveRawDraft}
      />

      {/* Full-Screen Detailed Nutrition Analysis Modal */}
      <DetailedNutritionModal
        visible={showDetailedAnalytics}
        onClose={() => setShowDetailedAnalytics(false)}
        store={store}
        endDate={targetDate}
        dailyKcalTarget={dailyKcalTarget}
        bodyWeightKg={resolvedBodyWeightKg}
      />

      {/* Edit Entry Amount & Meal Bottom Sheet */}
      <EditFoodEntryModal
        visible={editingEntry !== null}
        entry={editingEntry}
        date={targetDate}
        client={client}
        onClose={() => setEditingEntry(null)}
        onSaved={handleEditEntrySaved}
      />

      {/* Delete Confirmation Modal */}
      {(() => {
        const confirmCopy = pendingDeleteEntry
          ? formatDeleteConfirmation(pendingDeleteEntry)
          : null;
        return (
          <CustomAlertModal
            visible={confirmCopy !== null}
            type="danger"
            title={confirmCopy?.title ?? 'Kaydı sil?'}
            message={confirmCopy?.message}
            confirmText="Sil"
            cancelText="Vazgeç"
            onConfirm={handleConfirmDeleteEntry}
            onCancel={() => setPendingDeleteEntry(null)}
          />
        );
      })()}

      {/* Floating Undo Toast fixed above bottom tab bar (8s countdown + server-failure feedback) */}
      {undoSnackbar ? (
        <View
          style={[styles.undoSnackbarWrap, { bottom: 84 }]}
          pointerEvents="box-none"
          testID="nutrition-undo-toast"
        >
          {undoSnackbar.phase === 'error' ? (
            <View
              style={[styles.undoSnackbar, styles.undoSnackbarError]}
              accessibilityLiveRegion="assertive"
              accessibilityRole="alert"
            >
              <View style={styles.undoSnackbarBody}>
                <Ionicons
                  name="alert-circle"
                  size={18}
                  color={mode === 'dark' ? colors.pastel.rose : '#FFFFFF'}
                  accessible={false}
                  importantForAccessibility="no"
                />
                <View style={styles.undoSnackbarTextCol}>
                  <Text style={styles.undoSnackbarErrorTitle} numberOfLines={1}>
                    {undoSnackbar.message}
                  </Text>
                  {undoSnackbar.detail ? (
                    <Text style={styles.undoSnackbarErrorDetail} numberOfLines={2}>
                      {undoSnackbar.detail}
                    </Text>
                  ) : null}
                </View>
                <TouchableOpacity
                  style={styles.undoSnackbarCloseBtn}
                  onPress={dismissUndoSnackbar}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel="Bildirimi kapat"
                  testID="nutrition-undo-toast-dismiss"
                >
                  <Ionicons
                    name="close"
                    size={16}
                    color={mode === 'dark' ? colors.pastel.rose : '#FFFFFF'}
                  />
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View
              style={[styles.undoSnackbar, styles.undoSnackbarActive]}
              accessibilityLiveRegion="polite"
            >
              <View style={styles.undoSnackbarBody}>
                <Ionicons
                  name={
                    undoSnackbar.record.kind === 'single_delete'
                      ? 'trash-outline'
                      : 'checkmark-circle-outline'
                  }
                  size={16}
                  color={colors.primaryText}
                  accessible={false}
                  importantForAccessibility="no"
                />
                <Text style={styles.undoSnackbarText} numberOfLines={2}>
                  {undoSnackbar.message}
                </Text>
                {undoSnackbar.phase === 'active' ? (
                  <View
                    style={styles.undoCountdownBadge}
                    testID="nutrition-undo-countdown"
                  >
                    <Text style={styles.undoCountdownText}>
                      {`${Math.max(1, Math.ceil(undoRemainingMs / 1000))}s`}
                    </Text>
                  </View>
                ) : null}
                <TouchableOpacity
                  style={[
                    styles.undoSnackbarActionBtn,
                    undoSnackbar.phase === 'undoing' && styles.undoSnackbarActionBtnDisabled,
                  ]}
                  onPress={handleUndoSnackbarPress}
                  disabled={undoSnackbar.phase === 'undoing'}
                  activeOpacity={0.78}
                  accessibilityRole="button"
                  accessibilityLabel={undoSnackbar.actionLabel}
                  testID="nutrition-undo-action"
                >
                  {undoSnackbar.phase === 'undoing' ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <Text style={styles.undoSnackbarActionText}>{undoSnackbar.actionLabel}</Text>
                  )}
                </TouchableOpacity>
              </View>
              {undoSnackbar.phase === 'active' ? (
                <View style={styles.undoProgressTrack}>
                  <View
                    style={[
                      styles.undoProgressFill,
                      {
                        width: `${Math.max(
                          0,
                          Math.min(100, (undoRemainingMs / Math.max(1, undoSnackbar.durationMs)) * 100)
                        )}%`,
                      },
                    ]}
                  />
                </View>
              ) : null}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
};

const createStyles = (colors: ThemeColors, mode: 'dark' | 'light') =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: colors.background,
    },
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    contentContainer: {
      padding: 16,
      gap: 14,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    title: {
      fontSize: 19,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.3,
    },
    subtitle: {
      fontSize: 12,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
      marginTop: 1,
    },
    cachedBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: colors.pastel.amberBg,
      borderWidth: 1,
      borderColor: colors.pastel.amber,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    cachedBadgeText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
    emptyConnectionCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 28,
      paddingHorizontal: 18,
      alignItems: 'center',
      gap: 10,
      marginTop: 8,
    },
    emptyConnectionIconWrap: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: colors.pastel.amberBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyConnectionTitle: {
      fontSize: 15,
      fontWeight: '800',
      color: colors.textPrimary,
      textAlign: 'center',
    },
    emptyConnectionSub: {
      fontSize: 12,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 18,
    },
    toastBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      backgroundColor: colors.pastel.greenBg,
      borderWidth: 1,
      borderColor: colors.pastel.green,
      borderRadius: 8,
      paddingHorizontal: 11,
      paddingVertical: 8,
    },
    toastText: {
      flex: 1,
      fontSize: 12,
      fontWeight: '700',
      color: colors.pastel.green,
    },
    summaryCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 14,
      gap: 12,
    },
    summaryTopRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
    },
    summaryLabel: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.textMuted,
      letterSpacing: 0.7,
    },
    calorieRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 5,
      marginTop: 2,
    },
    calorieValue: {
      fontSize: 30,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.8,
      fontVariant: ['tabular-nums'],
    },
    calorieUnit: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    entryCountBadge: {
      alignItems: 'flex-end',
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    entryCountValue: {
      fontSize: 14,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    entryCountLabel: {
      fontSize: 10,
      color: colors.textMuted,
    },
    macroBarTrack: {
      flexDirection: 'row',
      height: 6,
      borderRadius: 3,
      overflow: 'hidden',
      backgroundColor: colors.surfaceSubtle,
      gap: 2,
    },
    macroBarSegment: {
      height: '100%',
      borderRadius: 2,
    },
    macroGrid: {
      flexDirection: 'row',
      gap: 8,
    },
    macroBox: {
      flex: 1,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 2,
    },
    macroBoxLabel: {
      fontSize: 11,
      fontWeight: '700',
    },
    macroBoxValue: {
      fontSize: 15,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    // --- Collapsible 14-Day Analytics Card ---
    analyticsCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    analyticsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 20,
      gap: 8,
    },
    analyticsHeaderToggle: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    analyticsHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    analyticsHeaderTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    analyticsHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      flexShrink: 1,
    },
    analyticsCollapsedHint: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    missingDaysPill: {
      backgroundColor: colors.pastel.amberBg,
      borderRadius: 5,
      paddingHorizontal: 6,
      paddingVertical: 2,
      maxWidth: 185,
    },
    missingDaysPillText: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.pastel.amber,
      fontVariant: ['tabular-nums'],
    },
    unverifiedNoticeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.pastel.amberBg,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 5,
    },
    unverifiedNoticeText: {
      flex: 1,
      fontSize: 10.5,
      fontWeight: '600',
      color: colors.pastel.amber,
    },
    analyticsBody: {
      marginTop: 6,
      paddingTop: 6,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      gap: 6,
    },
    analyticsLoadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 10,
    },
    analyticsErrorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      paddingVertical: 4,
    },
    analyticsErrorText: {
      fontSize: 11,
      color: colors.pastel.rose,
      flex: 1,
    },
    analyticsMutedText: {
      fontSize: 11,
      color: colors.textMuted,
    },
    analyticsMicroLabel: {
      fontSize: 9,
      fontWeight: '700',
      color: colors.textMuted,
      letterSpacing: 0.6,
    },
    trendRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    trendLeft: {
      flex: 1,
      gap: 1,
    },
    trendValueRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 4,
      flexWrap: 'wrap',
    },
    trendKcalValue: {
      fontSize: 16,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.4,
    },
    trendTargetText: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    trendDeltaText: {
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      marginLeft: 2,
    },
    analyticsMacroBlock: {
      gap: 4,
    },
    analyticsMacroBarTrack: {
      flexDirection: 'row',
      height: 5,
      borderRadius: 3,
      overflow: 'hidden',
      backgroundColor: colors.surfaceSubtle,
      gap: 2,
    },
    analyticsMacroLegendRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
    },
    analyticsMacroLegendItems: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexWrap: 'wrap',
      flex: 1,
    },
    analyticsMacroLegendText: {
      fontSize: 10,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    proteinFlagChip: {
      backgroundColor: colors.pastel.roseBg,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    proteinFlagText: {
      fontSize: 9,
      fontWeight: '700',
      color: colors.pastel.rose,
      fontVariant: ['tabular-nums'],
    },
    thresholdRow: {
      flexDirection: 'row',
      gap: 8,
    },
    thresholdChip: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
      gap: 6,
    },
    thresholdLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
    },
    thresholdDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    thresholdLabel: {
      fontSize: 11,
      fontWeight: '700',
    },
    thresholdValue: {
      fontSize: 10,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    topFoodsBlock: {
      gap: 2,
    },
    topFoodsHeader: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    topFoodsHint: {
      fontSize: 9,
      color: colors.textMuted,
    },
    topFoodsList: {
      gap: 1,
    },
    topFoodRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    topFoodRank: {
      width: 14,
      fontSize: 10,
      fontWeight: '600',
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    topFoodName: {
      flex: 1,
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: colors.textPrimary,
    },
    topFoodDays: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    detailedAnalyticsBtn: {
      marginTop: 4,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 7,
      paddingVertical: 8,
      paddingHorizontal: 10,
    },
    detailedAnalyticsBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    // --- Diary Sections ---
    sectionBlock: {
      gap: 8,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    sectionHint: {
      fontSize: 11,
      color: colors.textMuted,
    },
    mealsList: {
      gap: 10,
    },
    mealCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      overflow: 'hidden',
    },
    mealHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 10,
      backgroundColor: colors.surfaceElevated,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 8,
    },
    mealHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      flex: 1,
    },
    mealHeaderRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    mealAddBtn: {
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
      paddingHorizontal: 7,
      paddingVertical: 4,
    },
    mealAddBtnText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    mealIconBadge: {
      width: 28,
      height: 28,
      borderRadius: 7,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mealTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    mealSubtitle: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
      marginTop: 1,
    },
    mealKcalPill: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    mealKcalText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    mealEntriesList: {
      paddingHorizontal: 0,
    },
    entryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 10,
    },
    entryRowLast: {
      borderBottomWidth: 0,
    },
    entryLeft: {
      flex: 1,
      gap: 2,
    },
    entryTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    entryName: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textPrimary,
      flexShrink: 1,
    },
    brandChip: {
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
      maxWidth: 110,
    },
    brandChipText: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    entryServing: {
      fontSize: 11,
      color: colors.textMuted,
    },
    entryRight: {
      alignItems: 'flex-end',
      gap: 2,
    },
    entryKcal: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    entryMacros: {
      fontSize: 11,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    stateCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 26,
      paddingHorizontal: 16,
      alignItems: 'center',
      gap: 6,
    },
    stateTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
      textAlign: 'center',
    },
    stateSub: {
      fontSize: 12,
      color: colors.textMuted,
      textAlign: 'center',
      lineHeight: 17,
    },
    errorCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 22,
      paddingHorizontal: 16,
      alignItems: 'center',
      gap: 8,
    },
    errorIconWrap: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.pastel.roseBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    errorTitle: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    errorMessage: {
      fontSize: 12,
      color: colors.textSecondary,
      textAlign: 'center',
      lineHeight: 17,
    },
    retryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      borderRadius: 7,
      paddingHorizontal: 14,
      paddingVertical: 8,
      marginTop: 4,
    },
    retryBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.primaryText,
    },
    errorCardCompact: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 9,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 10,
    },
    errorRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      flex: 1,
    },
    cachedNoticeText: {
      fontSize: 11,
      color: colors.textSecondary,
      flex: 1,
    },
    retryBtnSmall: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 9,
      paddingVertical: 5,
    },
    retryBtnSmallText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    undoSnackbarWrap: {
      position: 'absolute',
      left: 16,
      right: 16,
      alignItems: 'center',
      zIndex: 50,
    },
    undoSnackbar: {
      width: '100%',
      maxWidth: 520,
      borderRadius: 12,
      overflow: 'hidden',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 0.4,
      shadowRadius: 16,
      elevation: 12,
    },
    undoSnackbarActive: {
      backgroundColor: colors.primary,
      borderWidth: 1,
      borderColor: colors.borderDark,
    },
    undoSnackbarError: {
      backgroundColor: mode === 'dark' ? '#3B1116' : '#B91C1C',
      borderWidth: 1.5,
      borderColor: mode === 'dark' ? colors.pastel.rose : '#991B1B',
    },
    undoSnackbarBody: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingLeft: 14,
      paddingRight: 10,
      paddingVertical: 11,
    },
    undoSnackbarTextCol: {
      flex: 1,
      gap: 2,
    },
    undoSnackbarText: {
      flex: 1,
      fontSize: 13,
      fontWeight: '700',
      color: colors.primaryText,
    },
    undoSnackbarErrorTitle: {
      fontSize: 13,
      fontWeight: '800',
      color: '#FFFFFF',
    },
    undoSnackbarErrorDetail: {
      fontSize: 11.5,
      fontWeight: '500',
      color: 'rgba(255, 255, 255, 0.85)',
    },
    undoSnackbarCloseBtn: {
      width: 36,
      height: 36,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    undoCountdownBadge: {
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
      backgroundColor:
        mode === 'dark' ? 'rgba(9, 9, 11, 0.14)' : 'rgba(255, 255, 255, 0.16)',
      minWidth: 30,
      alignItems: 'center',
    },
    undoCountdownText: {
      fontSize: 11.5,
      fontWeight: '800',
      color: colors.primaryText,
      fontVariant: ['tabular-nums'],
    },
    undoSnackbarActionBtn: {
      paddingHorizontal: 13,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: colors.primaryText,
      minWidth: 74,
      minHeight: 36,
      alignItems: 'center',
      justifyContent: 'center',
    },
    undoSnackbarActionBtnDisabled: {
      opacity: 0.65,
    },
    undoSnackbarActionText: {
      fontSize: 12.5,
      fontWeight: '800',
      color: colors.primary,
    },
    undoProgressTrack: {
      height: 3,
      width: '100%',
      backgroundColor:
        mode === 'dark' ? 'rgba(9, 9, 11, 0.14)' : 'rgba(255, 255, 255, 0.18)',
    },
    undoProgressFill: {
      height: '100%',
      backgroundColor: colors.primaryText,
      opacity: 0.72,
    },
  });
