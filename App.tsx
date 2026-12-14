import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  BackHandler,
  Platform,
  StatusBar,
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { ThemeColors, ThemeMode, ThemeProvider, setThemeMode, useTheme } from './src/theme';
import { I18nProvider, setLanguagePreference, useI18n } from './src/i18n';
import { Header } from './src/components/Header';
import { HomeTab } from './src/screens/HomeTab';
import { WorkoutTab, WorkoutSubTab } from './src/screens/WorkoutTab';
import { NutritionTab } from './src/screens/NutritionTab';
import { AnalyticsTab } from './src/screens/AnalyticsTab';
import { ActiveWorkoutModal } from './src/screens/ActiveWorkoutModal';
import { SettingsModal, SettingsSection } from './src/screens/SettingsModal';
import { WorkoutSummaryModal } from './src/components/WorkoutSummaryModal';
import { StreakModal } from './src/components/StreakModal';
import {
  getWorkouts,
  saveWorkout,
  deleteWorkout,
  getRoutines,
  saveRoutine,
  saveRoutinesOrder,
  deleteRoutine,
  getPersonalRecords,
  calculateUserStats,
  getActiveSession,
  saveActiveSession,
  clearActiveSession,
  saveActiveRestTimerEnd,
  getLocalDateString,
  getMondayOfWeek,
} from './src/services/storage';
import { AppSettings, DEFAULT_SETTINGS, getAppSettings, saveAppSettings } from './src/services/settings';
import { resolveNutritionTargets } from './src/services/fatsecret';
import { formatDayMonth } from './src/utils/turkishDate';
import { buildFreestyleSession, buildSessionFromRoutine } from './src/utils/sessionBuilder';
import { syncWorkoutToHealthConnect } from './src/services/healthConnectService';
import {
  configureNotifications,
  scheduleSessionReminder,
  cancelSessionReminder,
  scheduleRestTimerNotification,
  cancelRestTimerNotification,
  triggerPRNotification,
  triggerStreakMilestoneNotification,
} from './src/services/notifications';
import {
  syncRoutinesToWearable,
  syncWorkoutsHistoryToWearable,
  syncActiveSessionToWearable,
  getPendingWearActiveSession,
  getPendingWearRestTimer,
  initWearSyncListener,
  WearRestTimerUpdate,
} from './src/services/wearSyncService';
import { Routine, WorkoutSession, PersonalRecord } from './src/types/fitness';
import { updateStreakWidget } from './src/services/widgetService';

function AppContent() {
  const { mode, colors } = useTheme();
  const { pick } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [currentTab, setCurrentTab] = useState<'home' | 'workout' | 'nutrition' | 'analytics'>(
    'home'
  );
  const [workoutSubTab, setWorkoutSubTab] = useState<WorkoutSubTab>('routines');
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [workouts, setWorkouts] = useState<WorkoutSession[]>([]);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [prs, setPrs] = useState<Record<string, PersonalRecord>>({});
  const [activeSession, setActiveSession] = useState<WorkoutSession | null>(null);
  const [showActiveModal, setShowActiveModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<SettingsSection | undefined>(
    undefined
  );
  const [showSummaryModal, setShowSummaryModal] = useState(false);
  const [showStreakModal, setShowStreakModal] = useState(false);
  const [workoutDays, setWorkoutDays] = useState<number[]>([1, 2, 3, 4, 5, 6]);
  const [weeklyTargetHistory, setWeeklyTargetHistory] = useState<Record<string, number>>({});
  const [summarySession, setSummarySession] = useState<WorkoutSession | null>(null);
  // Saatten aynalanan son dinlenme zamanlayıcısı güncellemesi (her olay yeni nesne).
  const [remoteRestTimer, setRemoteRestTimer] = useState<WearRestTimerUpdate | null>(null);
  const hasLoadedRef = useRef(false);
  const activeSessionRef = useRef<WorkoutSession | null>(null);
  activeSessionRef.current = activeSession;

  const openSettings = useCallback((section?: SettingsSection) => {
    setSettingsInitialSection(section);
    setShowSettingsModal(true);
  }, []);

  const closeSettings = useCallback(() => {
    setShowSettingsModal(false);
    setSettingsInitialSection(undefined);
  }, []);

  useEffect(() => {
    configureNotifications();
    loadAllData().catch(err => {
      console.warn('Başlangıç verileri yüklenemedi:', err);
    });
    restoreActiveSession()
      .catch(err => {
        console.warn('Aktif seans geri yüklenemedi:', err);
      })
      .finally(() => {
        reconcileWearPendingState();
      });

    const unsubscribeWear = initWearSyncListener(
      () => {
        loadAllData();
      },
      async () => {
        const rData = await getRoutines();
        const appSettings = await getAppSettings();
        syncRoutinesToWearable(rData, appSettings);
        const wData = await getWorkouts();
        syncWorkoutsHistoryToWearable(wData);
        const savedSession = await getActiveSession();
        if (savedSession && !savedSession.completed) {
          syncActiveSessionToWearable(savedSession);
        }
      },
      {
        onActiveSessionUpdated: session => {
          if (!session) {
            // Saat seansı bitirdi veya vazgeçti; telefondaki aynayı ve dinlenme sayacını temizle.
            setActiveSession(null);
            setShowActiveModal(false);
            clearActiveSession();
            cancelSessionReminder();
            saveActiveRestTimerEnd(null);
            cancelRestTimerNotification();
            return;
          }
          const isNewSession = !activeSessionRef.current || activeSessionRef.current.id !== session.id;
          setActiveSession(session);
          saveActiveSession(session);
          if (isNewSession) {
            setShowActiveModal(true);
            scheduleSessionReminder(session.name);
          }
        },
        onRestTimerUpdated: (endTimeMs, totalSeconds, revision) => {
          setRemoteRestTimer({ endTimeMs, totalSeconds, revision });
        },
      }
    );

    return () => {
      unsubscribeWear();
    };
  }, []);

  const stats = useMemo(
    () => calculateUserStats(workouts, workoutDays, weeklyTargetHistory),
    [workouts, workoutDays, weeklyTargetHistory]
  );

  useEffect(() => {
    if (!hasLoadedRef.current) return;
    const todayStr = getLocalDateString();
    const todayCompleted = workouts.some(w => w.date === todayStr && w.completed !== false);
    updateStreakWidget(stats.streakDays, todayCompleted);
  }, [workouts, stats.streakDays]);

  const restoreActiveSession = async () => {
    const saved = await getActiveSession();
    if (saved && !saved.completed) {
      setActiveSession(saved);
      setShowActiveModal(true);
      scheduleSessionReminder(saved.name);
    }
  };

  /**
   * Saat, telefon JS kapalıyken aktif seansı veya dinlenme zamanlayıcısını
   * güncellemiş olabilir. Uygulama açılışında native ayna önbelleğini okuyup
   * yerel durumla uzlaştırır (WEAR_SYNC_PROTOCOL.md §5.1: getPending*State).
   */
  const reconcileWearPendingState = async () => {
    try {
      const pendingSession = await getPendingWearActiveSession();
      if (pendingSession && pendingSession.revision > 0) {
        if (pendingSession.session) {
          setActiveSession(pendingSession.session);
          setShowActiveModal(true);
          await saveActiveSession(pendingSession.session);
          scheduleSessionReminder(pendingSession.session.name);
        } else {
          // Saat antrenmanı telefon kapalıyken bitirdi/vazgeçti; bayat yerel seansı temizle.
          setActiveSession(null);
          setShowActiveModal(false);
          await clearActiveSession();
          cancelSessionReminder();
        }
      }
    } catch (e) {
      console.warn('Wear OS aktif seans uzlaştırma hatası:', e);
    }

    try {
      const pendingRest = await getPendingWearRestTimer();
      if (pendingRest && pendingRest.revision > 0) {
        setRemoteRestTimer({
          endTimeMs: pendingRest.endTimeMs,
          totalSeconds: pendingRest.endTimeMs !== null ? Math.max(1, Math.ceil((pendingRest.endTimeMs - Date.now()) / 1000)) : 0,
          revision: pendingRest.revision,
        });
        if (pendingRest.endTimeMs !== null) {
          await saveActiveRestTimerEnd(pendingRest.endTimeMs);
          scheduleRestTimerNotification(pendingRest.endTimeMs);
        } else {
          await saveActiveRestTimerEnd(null);
          cancelRestTimerNotification();
        }
      }
    } catch (e) {
      console.warn('Wear OS dinlenme zamanlayıcısı uzlaştırma hatası:', e);
    }
  };

  const loadAllData = async () => {
    const [wData, rData, prData, appSettingsData] = await Promise.all([
      getWorkouts(),
      getRoutines(),
      getPersonalRecords(),
      getAppSettings(),
    ]);
    hasLoadedRef.current = true;
    const resolvedTheme: ThemeMode = appSettingsData.themeMode === 'light' ? 'light' : 'dark';
    setThemeMode(resolvedTheme);
    setLanguagePreference(appSettingsData.language ?? 'system');

    setAppSettings(appSettingsData);
    setWorkouts(wData);
    setRoutines(rData);
    setPrs(prData);
    syncRoutinesToWearable(rData, appSettingsData);
    syncWorkoutsHistoryToWearable(wData);
    if (appSettingsData.workoutDays) {
      setWorkoutDays(appSettingsData.workoutDays);
    }
    if (appSettingsData.weeklyTargetHistory) {
      setWeeklyTargetHistory(appSettingsData.weeklyTargetHistory);
    }
  };

  const handleToggleTheme = useCallback(async () => {
    const nextMode: ThemeMode = mode === 'dark' ? 'light' : 'dark';
    setThemeMode(nextMode);
    await saveAppSettings({ themeMode: nextMode });
  }, [mode]);

  const handleStartSession = (session: WorkoutSession) => {
    setActiveSession(session);
    setShowActiveModal(true);
    saveActiveSession(session);
    scheduleSessionReminder(session.name);
    syncActiveSessionToWearable(session);
  };

  const handleUpdateActiveSession = (session: WorkoutSession) => {
    setActiveSession(session);
    saveActiveSession(session);
    syncActiveSessionToWearable(session);
  };

  const handleFinishActiveSession = async (completedSession: WorkoutSession) => {
    setShowActiveModal(false);
    setActiveSession(null);
    syncActiveSessionToWearable(null);
    await clearActiveSession();
    cancelSessionReminder();

    const previousPrs = prs;
    const updated = await saveWorkout(completedSession);
    setWorkouts(updated);
    syncWorkoutsHistoryToWearable(updated);
    const updatedPrs = await getPersonalRecords();
    setPrs(updatedPrs);

    // Bildirimler: PR Kontrolü (kardiyo 0 kg hariç, egzersiz başına tek bildirim)
    const notifiedExIds = new Set<string>();
    completedSession.exercises.forEach(ex => {
      if (ex.category === 'Kardiyo' || notifiedExIds.has(ex.exerciseId)) return;
      const prevPR = previousPrs[ex.exerciseId];
      const newPR = updatedPrs[ex.exerciseId];
      if (
        newPR &&
        newPR.maxWeight > 0 &&
        (!prevPR ||
          newPR.maxWeight > prevPR.maxWeight ||
          (newPR.maxWeight === prevPR.maxWeight && newPR.maxReps > prevPR.maxReps) ||
          (newPR.maxEstimatedOneRepMax || 0) > (prevPR.maxEstimatedOneRepMax || 0))
      ) {
        notifiedExIds.add(ex.exerciseId);
        triggerPRNotification(newPR.exerciseName, newPR.maxWeight, newPR.maxReps);
      }
    });

    // Seri Bildirimi Kontrolü (yalnızca seri arttığında)
    const newStats = calculateUserStats(updated, workoutDays, weeklyTargetHistory);
    const milestones = [3, 7, 14, 21, 30, 60, 90, 100, 365];
    if (newStats.streakDays > stats.streakDays && milestones.includes(newStats.streakDays)) {
      triggerStreakMilestoneNotification(newStats.streakDays);
    }

    // Health Connect Senkronizasyonu
    try {
      const settings = await getAppSettings();
      if (settings.healthConnectEnabled) {
        await syncWorkoutToHealthConnect(completedSession);
      }
    } catch (e) {
      console.warn('Health Connect senkronizasyon hatası:', e);
    }

    setSummarySession(completedSession);
    setShowSummaryModal(true);
  };

  const handleCancelActiveSession = () => {
    setShowActiveModal(false);
    setActiveSession(null);
    syncActiveSessionToWearable(null);
    clearActiveSession();
    cancelSessionReminder();
  };

  const handleBackgroundSession = () => {
    setShowActiveModal(false);
  };

  const handleSaveRoutine = async (routine: Routine) => {
    const updated = await saveRoutine(routine);
    setRoutines(updated);
    syncRoutinesToWearable(updated, await getAppSettings());
  };

  const handleReorderRoutines = async (updatedRoutines: Routine[]) => {
    const updated = await saveRoutinesOrder(updatedRoutines);
    setRoutines(updated);
    syncRoutinesToWearable(updated, await getAppSettings());
  };

  const handleDeleteRoutine = async (id: string) => {
    const updated = await deleteRoutine(id);
    setRoutines(updated);
    syncRoutinesToWearable(updated, await getAppSettings());
  };

  const handleDeleteWorkout = async (id: string) => {
    const updated = await deleteWorkout(id);
    setWorkouts(updated);
    syncWorkoutsHistoryToWearable(updated);
    const updatedPrs = await getPersonalRecords();
    setPrs(updatedPrs);
  };

  const handleUpdateWorkout = async (updatedWorkout: WorkoutSession) => {
    const updated = await saveWorkout(updatedWorkout);
    setWorkouts(updated);
    syncWorkoutsHistoryToWearable(updated);
    const updatedPrs = await getPersonalRecords();
    setPrs(updatedPrs);
  };

  const handleReuseWorkout = (pastSession: WorkoutSession) => {
    const repeatSuffix = pick('(Tekrar)', '(Repeat)');
    const newSession: WorkoutSession = {
      id: `session_${Date.now()}`,
      name: `${pastSession.name} ${repeatSuffix}`,
      date: getLocalDateString(),
      startTime: Date.now(),
      durationSeconds: 0,
      totalVolume: 0,
      totalSets: 0,
      completed: false,
      exercises: pastSession.exercises.map(ex => ({
        ...ex,
        id: `wex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        feedback: undefined,
        notes: undefined,
        sets: ex.sets.map(s => ({
          ...s,
          id: `set_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          completed: false,
          isPR: undefined,
          caloriesBurned: undefined,
        })),
      })),
    };
    handleStartSession(newSession);
  };

  const resolvedNutritionTargets = useMemo(
    () =>
      resolveNutritionTargets({
        dailyKcalTarget: appSettings.dailyKcalTarget,
        dailyProteinTargetG: appSettings.dailyProteinTargetG,
        bodyWeightKg: appSettings.bodyWeightKg,
      }),
    [appSettings.dailyKcalTarget, appSettings.dailyProteinTargetG, appSettings.bodyWeightKg]
  );
  const kcalTarget = resolvedNutritionTargets.kcalTarget;
  const proteinTargetG = resolvedNutritionTargets.proteinTargetG;

  const handleSelectTab = (tab: 'home' | 'workout' | 'nutrition' | 'analytics') => {
    // Tapping the Antrenman tab always lands on its root segment.
    if (tab === 'workout') setWorkoutSubTab('routines');
    setCurrentTab(tab);
  };

  const openWorkoutSubTab = (subTab: WorkoutSubTab) => {
    setWorkoutSubTab(subTab);
    setCurrentTab('workout');
  };

  const handleStartRoutineFromHome = (routine: Routine) => {
    handleStartSession(buildSessionFromRoutine(routine, appSettings.defaultRir ?? 1));
  };

  const headerTitle =
    currentTab === 'home'
      ? `${pick('Bugün', 'Today')} · ${formatDayMonth(getLocalDateString())}`
      : currentTab === 'workout'
      ? pick('Antrenman', 'Workout')
      : 'FitHash';

  /**
   * Android hardware back:
   *  - any open RN <Modal> intercepts Back first via its native Dialog `onRequestClose`;
   *    if a stray back event still reaches MainActivity while a root modal is open,
   *    dismiss/minimize the topmost modal and consume the event (never exit behind a modal);
   *  - a non-root Antrenman segment returns to Programlar;
   *  - any other tab returns to Bugün;
   *  - Bugün itself returns false so Android exits the app (no stale stack).
   */
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showSummaryModal) {
        setShowSummaryModal(false);
        return true;
      }
      if (showStreakModal) {
        setShowStreakModal(false);
        return true;
      }
      if (showSettingsModal) {
        closeSettings();
        return true;
      }
      if (showActiveModal) {
        setShowActiveModal(false);
        return true;
      }
      if (currentTab === 'workout' && workoutSubTab !== 'routines') {
        setWorkoutSubTab('routines');
        return true;
      }
      if (currentTab !== 'home') {
        setCurrentTab('home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    currentTab,
    workoutSubTab,
    showActiveModal,
    showSettingsModal,
    showSummaryModal,
    showStreakModal,
    closeSettings,
  ]);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.container} edges={['right', 'bottom', 'left']}>
        <StatusBar
          barStyle={mode === 'dark' ? 'light-content' : 'dark-content'}
          backgroundColor={colors.background}
        />

        {/* Top Application Header */}
        <Header
          title={headerTitle}
          streakDays={stats.streakDays}
          onOpenSettings={() => openSettings()}
          onOpenStreak={() => setShowStreakModal(true)}
          onToggleTheme={handleToggleTheme}
        />

        {/* Tab Screen Content */}
        <View style={styles.mainContent}>
          {currentTab === 'home' && (
            <HomeTab
              workouts={workouts}
              routines={routines}
              workoutDays={workoutDays}
              activeSession={activeSession}
              streakDays={stats.streakDays}
              kcalTarget={kcalTarget}
              proteinTargetG={proteinTargetG}
              onOpenDiary={() => setCurrentTab('nutrition')}
              onOpenComposer={() => setCurrentTab('nutrition')}
              onOpenHistory={() => openWorkoutSubTab('history')}
              onOpenRoutines={() => openWorkoutSubTab('routines')}
              onOpenActiveSession={() => setShowActiveModal(true)}
              onStartRoutine={handleStartRoutineFromHome}
              onStartFreestyle={() => handleStartSession(buildFreestyleSession())}
              onOpenStreak={() => setShowStreakModal(true)}
              onOpenNutritionSettings={() => openSettings('nutrition')}
            />
          )}

          {currentTab === 'workout' && (
            <WorkoutTab
              routines={routines}
              activeSession={activeSession}
              onStartSession={handleStartSession}
              onOpenActiveSession={() => setShowActiveModal(true)}
              onSaveRoutine={handleSaveRoutine}
              onReorderRoutines={handleReorderRoutines}
              onDeleteRoutine={handleDeleteRoutine}
              subTab={workoutSubTab}
              onChangeSubTab={setWorkoutSubTab}
              workouts={workouts}
              prs={prs}
              onDeleteWorkout={handleDeleteWorkout}
              onReuseWorkout={handleReuseWorkout}
              onUpdateWorkout={handleUpdateWorkout}
            />
          )}

          {currentTab === 'nutrition' && (
            <NutritionTab
              dailyKcalTarget={appSettings.dailyKcalTarget}
              dailyProteinTargetG={appSettings.dailyProteinTargetG}
              bodyWeightKg={appSettings.bodyWeightKg}
              onOpenNutritionSettings={() => openSettings('nutrition')}
            />
          )}

          {currentTab === 'analytics' && (
            <AnalyticsTab
              workouts={workouts}
              prs={prs}
              workoutDays={workoutDays}
              weeklyTargetHistory={weeklyTargetHistory}
            />
          )}
        </View>

        {/* Bottom fade: masks content scrolling beneath the floating nav */}
        <LinearGradient
          colors={[`${colors.background}00`, `${colors.background}DB`, colors.background]}
          locations={[0, 0.52, 1]}
          style={[styles.bottomFade, { pointerEvents: 'none' }]}
        />

        {/* Structured 4-Column Segmented Bottom Navigation Bar */}
        <View style={styles.bottomNavContainer}>
          <View style={styles.segmentedBar}>
            {(
              [
                { id: 'home', label: pick('Bugün', 'Today'), icon: 'home-outline', iconActive: 'home' },
                { id: 'workout', label: pick('Antrenman', 'Workout'), icon: 'barbell-outline', iconActive: 'barbell' },
                { id: 'nutrition', label: pick('Beslenme', 'Nutrition'), icon: 'nutrition-outline', iconActive: 'nutrition' },
                { id: 'analytics', label: pick('Analiz', 'Analytics'), icon: 'stats-chart-outline', iconActive: 'stats-chart' },
              ] as const
            ).map(tab => {
              const isActive = currentTab === tab.id;
              return (
                <TouchableOpacity
                  key={tab.id}
                  style={[styles.navTab, isActive && styles.activeNavTab]}
                  onPress={() => handleSelectTab(tab.id)}
                  activeOpacity={0.8}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: isActive }}
                >
                  <Ionicons
                    name={isActive ? tab.iconActive : tab.icon}
                    size={17}
                    color={isActive ? colors.primaryText : colors.textSecondary}
                  />
                  <Text
                    style={[styles.navText, isActive && styles.activeNavText]}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                  >
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* Active Workout Session Tracker Modal */}
        <ActiveWorkoutModal
          visible={showActiveModal}
          activeSession={activeSession}
          onUpdateSession={handleUpdateActiveSession}
          onFinishSession={handleFinishActiveSession}
          onCancelSession={handleCancelActiveSession}
          onBackgroundSession={handleBackgroundSession}
          remoteRestTimer={remoteRestTimer}
        />

        {/* Settings Modal */}
        <SettingsModal
          visible={showSettingsModal}
          initialSection={settingsInitialSection}
          onClose={closeSettings}
          onDataReload={loadAllData}
        />

        {/* Streak & Workout Days Modal */}
        <StreakModal
          visible={showStreakModal}
          onClose={() => setShowStreakModal(false)}
          workouts={workouts}
          workoutDays={workoutDays}
          weeklyTargetHistory={weeklyTargetHistory}
          onUpdateWorkoutDays={async (newDays) => {
            const newTarget = newDays.length;
            const currentMondayStr = getLocalDateString(getMondayOfWeek(new Date()));
            const updatedHistory = { ...(weeklyTargetHistory || {}) };

            // If history is currently empty, backfill previous weeks with oldTarget so past weeks retain their goal
            if (Object.keys(updatedHistory).length === 0) {
              const oldTarget = workoutDays.length;
              for (let w = 24; w >= 1; w--) {
                const pastMon = new Date();
                pastMon.setDate(pastMon.getDate() - w * 7);
                const pastMonStr = getLocalDateString(getMondayOfWeek(pastMon));
                updatedHistory[pastMonStr] = oldTarget;
              }
            }
            updatedHistory[currentMondayStr] = newTarget;

            setWorkoutDays(newDays);
            setWeeklyTargetHistory(updatedHistory);
            await saveAppSettings({
              workoutDays: newDays,
              weeklyTargetHistory: updatedHistory,
            });
          }}
        />

        {/* Workout Summary Celebration Modal */}
        <WorkoutSummaryModal
          visible={showSummaryModal}
          session={summarySession}
          onClose={() => setShowSummaryModal(false)}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </I18nProvider>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    mainContent: {
      flex: 1,
    },
    bottomFade: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: 92,
    },
    bottomNavContainer: {
      position: 'absolute',
      bottom: 14,
      left: 16,
      right: 16,
      alignItems: 'center',
      justifyContent: 'center',
    },
    segmentedBar: {
      flexDirection: 'row',
      alignItems: 'center',
      width: '100%',
      backgroundColor: colors.surfaceElevated,
      borderRadius: 8,
      padding: 4,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 4,
    },
    navTab: {
      flex: 1,
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      minHeight: 50,
      paddingVertical: 6,
      paddingHorizontal: 3,
      borderRadius: 6,
    },
    activeNavTab: {
      backgroundColor: colors.primary,
    },
    navText: {
      color: colors.textSecondary,
      fontWeight: '600',
      fontSize: 11,
      letterSpacing: -0.2,
    },
    activeNavText: {
      color: colors.primaryText,
      fontWeight: '700',
      fontSize: 11,
      letterSpacing: -0.2,
    },
  });
