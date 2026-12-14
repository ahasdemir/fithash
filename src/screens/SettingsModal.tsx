import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Linking,
  Switch,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeColors, ThemeMode, setThemeMode, useTheme } from '../theme';
import {
  LanguagePreference,
  getResolvedSystemLanguage,
  setLanguagePreference,
  useI18n,
} from '../i18n';
import {
  getAppSettings,
  saveAppSettings,
  exportFullDataJSON,
  exportWorkoutsCSV,
  importFullDataJSON,
} from '../services/settings';
import {
  clearNutritionConnection,
  getEnvNutritionConnection,
  loadNutritionConnection,
  loadUseProxyMode,
  saveNutritionConnection,
  saveUseProxyMode,
  testNutritionConnection,
  validateNutritionConnectionInput,
} from '../services/settings/nutritionConnection';
import {
  FatSecretOAuthError,
  accessToken,
  authorizeUrl,
  clearFatSecretCredentials,
  hasFatSecretCredentials,
  requestToken,
  saveFatSecretCredentials,
} from '../services/fatsecret';
import {
  DEFAULT_AI_MODEL,
  clearAiKey,
  getAiModel,
  hasAiKey,
  setAiKey,
  setAiModel,
} from '../services/ai/keyStore';
import { parseMealText } from '../services/ai/geminiText';
import {
  requestHealthConnectPermissions,
  syncAllWorkoutsToHealthConnect,
  checkHealthConnectPermissions,
} from '../services/healthConnectService';
import { getWorkouts, getRoutines, clearCachedAIAnalysis, getLocalDateString } from '../services/storage';
import { syncRoutinesToWearable } from '../services/wearSyncService';
import { CustomAlertModal, CustomAlertOptions } from '../components/CustomAlertModal';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';

export type SettingsSection = 'nutrition';

interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
  onDataReload: () => void;
  initialSection?: SettingsSection;
}

const REST_TIME_OPTIONS = [30, 60, 90, 120, 180];
const RIR_OPTIONS = [0, 1, 2, 3];

/** Parses a free-text numeric field; blank/invalid clears the goal (undefined). */
const parseOptionalPositiveNumber = (raw: string): number | undefined => {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return undefined;
  const value = Number(normalized);
  return Number.isFinite(value) && value > 0 ? value : undefined;
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  visible,
  onClose,
  onDataReload,
  initialSection,
}) => {
  const insets = useSafeAreaInsets();
  const { mode, colors } = useTheme();
  const { preference: languagePreference, pick } = useI18n();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const scrollViewRef = useRef<ScrollView | null>(null);
  const nutritionSectionYRef = useRef<number | null>(null);
  const hasScrolledToInitialRef = useRef(false);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightNutritionSection, setHighlightNutritionSection] = useState(false);

  const [customAlert, setCustomAlert] = useState<CustomAlertOptions | null>(null);
  const [defaultRestSeconds, setDefaultRestSeconds] = useState(90);
  const [autoStartRestTimer, setAutoStartRestTimer] = useState(true);
  const [defaultRir, setDefaultRir] = useState(1);
  const [healthConnectEnabled, setHealthConnectEnabled] = useState(false);
  // Nutrition goals (Bugün / Beslenme / Analiz read the same values)
  const [kcalTargetInput, setKcalTargetInput] = useState('');
  const [proteinTargetInput, setProteinTargetInput] = useState('');
  const [bodyWeightInput, setBodyWeightInput] = useState('');
  const [isSyncingHC, setIsSyncingHC] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Direct On-Device FatSecret OAuth1 Account State
  const [fatSecretConnected, setFatSecretConnected] = useState(false);
  const [consumerKeyInput, setConsumerKeyInput] = useState('');
  const [consumerSecretInput, setConsumerSecretInput] = useState('');
  const [showConsumerSecret, setShowConsumerSecret] = useState(false);
  const [pendingRequestToken, setPendingRequestToken] = useState<{
    oauthToken: string;
    oauthTokenSecret: string;
    authUrl: string;
  } | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [isConnectingFatSecret, setIsConnectingFatSecret] = useState(false);
  const [fatSecretStatus, setFatSecretStatus] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const fatSecretReqIdRef = useRef(0);

  // Advanced Opt-In Proxy Settings State (default off)
  const [useProxyMode, setUseProxyMode] = useState(false);
  const [proxyUrlInput, setProxyUrlInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [hasRuntimeOverride, setHasRuntimeOverride] = useState(false);
  const [envFallbackUrl, setEnvFallbackUrl] = useState<string | null>(null);
  const [isTestingConnection, setIsTestingConnection] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const testReqIdRef = useRef(0);

  // On-device AI Meal Logging State (key is NEVER pre-filled or read back to UI)
  const [aiKeyConfigured, setAiKeyConfigured] = useState(false);
  const [aiKeyInput, setAiKeyInput] = useState('');
  const [showAiKey, setShowAiKey] = useState(false);
  const [aiModelInput, setAiModelInput] = useState(DEFAULT_AI_MODEL);
  const [aiStatus, setAiStatus] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Export / Import Modals State
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportType, setExportType] = useState<'JSON' | 'CSV'>('JSON');
  const [exportContent, setExportContent] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [importText, setImportText] = useState('');

  const systemDetectedLang = getResolvedSystemLanguage();
  const systemDetectedLangLabel = systemDetectedLang === 'tr' ? 'Türkçe' : 'English';

  const scrollToNutritionSection = () => {
    if (
      !visible ||
      initialSection !== 'nutrition' ||
      hasScrolledToInitialRef.current ||
      nutritionSectionYRef.current === null
    ) {
      return;
    }
    hasScrolledToInitialRef.current = true;
    const targetY = Math.max(0, nutritionSectionYRef.current - 12);
    setTimeout(() => {
      scrollViewRef.current?.scrollTo({ y: targetY, animated: true });
    }, 80);
    setHighlightNutritionSection(true);
    if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current);
    highlightTimeoutRef.current = setTimeout(() => {
      setHighlightNutritionSection(false);
    }, 1800);
  };

  useEffect(() => {
    if (visible) {
      loadSettings();
      scrollToNutritionSection();
    } else {
      hasScrolledToInitialRef.current = false;
      setShowApiKey(false);
      setShowConsumerSecret(false);
      setAiKeyInput('');
      setShowAiKey(false);
      setAiStatus(null);
      setHighlightNutritionSection(false);
      testReqIdRef.current += 1;
      setIsTestingConnection(false);
      fatSecretReqIdRef.current += 1;
      setIsConnectingFatSecret(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialSection]);

  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  const loadSettings = async () => {
    const [s, runtimeConn, hasCreds, proxyEnabled, hasAi, savedAiModel] = await Promise.all([
      getAppSettings(),
      loadNutritionConnection(),
      hasFatSecretCredentials(),
      loadUseProxyMode(),
      hasAiKey(),
      getAiModel(),
    ]);
    setDefaultRestSeconds(s.defaultRestSeconds ?? 90);
    setAutoStartRestTimer(s.autoStartRestTimer ?? true);
    setDefaultRir(s.defaultRir ?? 1);
    setHealthConnectEnabled(s.healthConnectEnabled ?? false);
    setKcalTargetInput(typeof s.dailyKcalTarget === 'number' ? String(s.dailyKcalTarget) : '');
    setProteinTargetInput(
      typeof s.dailyProteinTargetG === 'number' ? String(s.dailyProteinTargetG) : ''
    );
    setBodyWeightInput(typeof s.bodyWeightKg === 'number' ? String(s.bodyWeightKg) : '');

    setFatSecretConnected(hasCreds);
    setUseProxyMode(proxyEnabled);
    setShowConsumerSecret(false);
    setFatSecretStatus(null);
    if (hasCreds) {
      setConsumerKeyInput('');
      setConsumerSecretInput('');
      setPendingRequestToken(null);
      setPinInput('');
    }

    const envConn = getEnvNutritionConnection();
    setHasRuntimeOverride(Boolean(runtimeConn));
    setEnvFallbackUrl(envConn?.proxyUrl ?? null);
    setProxyUrlInput(runtimeConn?.proxyUrl ?? '');
    setApiKeyInput(runtimeConn?.apiKey ?? '');
    setShowApiKey(false);
    setConnectionStatus(null);

    setAiKeyConfigured(hasAi);
    setAiKeyInput('');
    setShowAiKey(false);
    setAiModelInput(savedAiModel);
    setAiStatus(null);
  };

  const handleStartFatSecretConnect = async () => {
    const ck = consumerKeyInput.trim();
    const cs = consumerSecretInput.trim();
    if (!ck || !cs) {
      setFatSecretStatus({
        tone: 'error',
        text: pick(
          'Consumer Key ve Consumer Secret alanlarını doldurun.',
          'Fill in both Consumer Key and Consumer Secret.'
        ),
      });
      return;
    }

    const reqId = ++fatSecretReqIdRef.current;
    setIsConnectingFatSecret(true);
    setFatSecretStatus(null);

    try {
      const tokenPair = await requestToken(ck, cs);
      if (reqId !== fatSecretReqIdRef.current) return;

      const url = authorizeUrl(tokenPair.oauthToken);
      setPendingRequestToken({
        oauthToken: tokenPair.oauthToken,
        oauthTokenSecret: tokenPair.oauthTokenSecret,
        authUrl: url,
      });
      setPinInput('');
      setFatSecretStatus({
        tone: 'info',
        text: pick(
          'Tarayıcıda FatSecret iznini onaylayıp aldığınız PIN kodunu aşağıya girin.',
          'Approve FatSecret in your browser and enter the PIN code below.'
        ),
      });

      try {
        await Linking.openURL(url);
      } catch {
        setFatSecretStatus({
          tone: 'error',
          text: pick('Tarayıcı açılamadı. Tekrar deneyin.', 'Could not open browser. Please try again.'),
        });
      }
    } catch (err: unknown) {
      if (reqId !== fatSecretReqIdRef.current) return;
      const msg =
        err instanceof FatSecretOAuthError
          ? err.message
          : pick('FatSecret bağlantısı başlatılamadı.', 'Could not start FatSecret connection.');
      setFatSecretStatus({ tone: 'error', text: msg });
    } finally {
      if (reqId === fatSecretReqIdRef.current) {
        setIsConnectingFatSecret(false);
      }
    }
  };

  const handleSubmitFatSecretPin = async () => {
    if (!pendingRequestToken) return;
    const ck = consumerKeyInput.trim();
    const cs = consumerSecretInput.trim();
    const pin = pinInput.trim();
    if (!pin) {
      setFatSecretStatus({
        tone: 'error',
        text: pick('FatSecret ekranındaki PIN kodunu girin.', 'Enter the PIN shown on FatSecret.'),
      });
      return;
    }

    const reqId = ++fatSecretReqIdRef.current;
    setIsConnectingFatSecret(true);
    setFatSecretStatus(null);

    try {
      const access = await accessToken(
        ck,
        cs,
        pendingRequestToken.oauthToken,
        pendingRequestToken.oauthTokenSecret,
        pin
      );
      if (reqId !== fatSecretReqIdRef.current) return;

      await saveFatSecretCredentials({
        consumerKey: ck,
        consumerSecret: cs,
        oauthToken: access.oauthToken,
        oauthTokenSecret: access.oauthTokenSecret,
      });
      if (reqId !== fatSecretReqIdRef.current) return;

      setFatSecretConnected(true);
      setConsumerKeyInput('');
      setConsumerSecretInput('');
      setShowConsumerSecret(false);
      setPendingRequestToken(null);
      setPinInput('');
      setFatSecretStatus({
        tone: 'success',
        text: pick('FatSecret hesabı başarıyla bağlandı.', 'FatSecret account connected successfully.'),
      });
      onDataReload();
    } catch (err: unknown) {
      if (reqId !== fatSecretReqIdRef.current) return;
      const msg =
        err instanceof FatSecretOAuthError
          ? err.message
          : pick(
              'PIN doğrulanamadı. Yeniden bağlanmayı deneyin.',
              'Could not verify PIN. Please try connecting again.'
            );
      setFatSecretStatus({ tone: 'error', text: msg });
    } finally {
      if (reqId === fatSecretReqIdRef.current) {
        setIsConnectingFatSecret(false);
      }
    }
  };

  const handleDisconnectFatSecret = async () => {
    fatSecretReqIdRef.current += 1;
    setIsConnectingFatSecret(false);
    try {
      await clearFatSecretCredentials();
      setFatSecretConnected(false);
      setConsumerKeyInput('');
      setConsumerSecretInput('');
      setShowConsumerSecret(false);
      setPendingRequestToken(null);
      setPinInput('');
      setFatSecretStatus({
        tone: 'info',
        text: pick(
          'FatSecret bağlantısı kesildi ve güvenli depo temizlendi.',
          'FatSecret disconnected and secure storage cleared.'
        ),
      });
      onDataReload();
    } catch {
      setFatSecretStatus({
        tone: 'error',
        text: pick('FatSecret bağlantısı kesilemedi.', 'Could not disconnect FatSecret.'),
      });
    }
  };

  const handleToggleUseProxyMode = async (nextValue: boolean) => {
    setUseProxyMode(nextValue);
    try {
      await saveUseProxyMode(nextValue);
      onDataReload();
    } catch {
      setUseProxyMode(!nextValue);
    }
  };

  const handleTestNutritionConnection = async () => {
    const reqId = ++testReqIdRef.current;
    setIsTestingConnection(true);
    setConnectionStatus(null);

    try {
      const envConn = getEnvNutritionConnection();
      const candidate =
        proxyUrlInput.trim() === '' && !hasRuntimeOverride && envConn
          ? { proxyUrl: envConn.proxyUrl, apiKey: envConn.apiKey }
          : { proxyUrl: proxyUrlInput, apiKey: apiKeyInput };

      const result = await testNutritionConnection(candidate);
      if (reqId !== testReqIdRef.current) return;

      if (result.ok) {
        setConnectionStatus({
          tone: 'success',
          text: pick(`Bağlı · ${result.latencyMs} ms`, `Connected · ${result.latencyMs} ms`),
        });
      } else {
        setConnectionStatus({
          tone: 'error',
          text: pick(`Bağlanılamadı: ${result.reason}`, `Connection failed: ${result.reason}`),
        });
      }
    } catch {
      if (reqId !== testReqIdRef.current) return;
      setConnectionStatus({
        tone: 'error',
        text: pick('Bağlanılamadı: Beklenmeyen hata', 'Connection failed: Unexpected error'),
      });
    } finally {
      if (reqId === testReqIdRef.current) {
        setIsTestingConnection(false);
      }
    }
  };

  const handleSaveNutritionConnection = async () => {
    const validated = validateNutritionConnectionInput({
      proxyUrl: proxyUrlInput,
      apiKey: apiKeyInput,
    });
    if (!validated.ok) {
      setConnectionStatus({
        tone: 'error',
        text: validated.error,
      });
      return;
    }

    try {
      const saved = await saveNutritionConnection(validated.value);
      setProxyUrlInput(saved.proxyUrl);
      setApiKeyInput(saved.apiKey);
      setHasRuntimeOverride(true);
      setConnectionStatus({
        tone: 'success',
        text: pick('Bağlantı kaydedildi.', 'Connection saved.'),
      });
      onDataReload();
    } catch {
      setConnectionStatus({
        tone: 'error',
        text: pick('Bağlantı kaydedilemedi.', 'Could not save connection.'),
      });
    }
  };

  const handleClearNutritionConnection = async () => {
    testReqIdRef.current += 1;
    setIsTestingConnection(false);
    try {
      await clearNutritionConnection();
      const envConn = getEnvNutritionConnection();
      setProxyUrlInput('');
      setApiKeyInput('');
      setShowApiKey(false);
      setHasRuntimeOverride(false);
      setEnvFallbackUrl(envConn?.proxyUrl ?? null);
      setConnectionStatus({
        tone: 'info',
        text: envConn
          ? pick(
              'Özel ayar temizlendi; varsayılan bağlantı kullanılıyor.',
              'Custom setting cleared; using default connection.'
            )
          : pick('Özel ayar temizlendi.', 'Custom setting cleared.'),
      });
      onDataReload();
    } catch {
      setConnectionStatus({
        tone: 'error',
        text: pick('Bağlantı ayarları temizlenemedi.', 'Could not clear connection settings.'),
      });
    }
  };

  const handleSaveAiSettings = async () => {
    const trimmedKey = aiKeyInput.trim();
    const nextModel = aiModelInput.trim() || DEFAULT_AI_MODEL;

    if (!trimmedKey && !aiKeyConfigured) {
      setAiStatus({
        tone: 'error',
        text: pick('Lütfen bir API anahtarı girin.', 'Please enter an API key.'),
      });
      return;
    }

    try {
      await setAiModel(nextModel);
      if (trimmedKey) {
        await setAiKey(trimmedKey);
        setAiKeyConfigured(true);
      }
      setAiKeyInput('');
      setShowAiKey(false);
      setAiModelInput(nextModel);
      setAiStatus({
        tone: 'success',
        text: pick('AI ayarları kaydedildi.', 'AI settings saved.'),
      });
    } catch {
      setAiStatus({
        tone: 'error',
        text: pick('AI ayarları kaydedilemedi.', 'Could not save AI settings.'),
      });
    }
  };

  const handleClearAiSettings = async () => {
    try {
      await clearAiKey();
      await setAiModel(DEFAULT_AI_MODEL);
      setAiKeyConfigured(false);
      setAiKeyInput('');
      setShowAiKey(false);
      setAiModelInput(DEFAULT_AI_MODEL);
      setAiStatus({
        tone: 'info',
        text: pick('AI anahtarı temizlendi.', 'AI key cleared.'),
      });
    } catch {
      setAiStatus({
        tone: 'error',
        text: pick('AI anahtarı temizlenemedi.', 'Could not clear AI key.'),
      });
    }
  };

  const handleTestAiConnection = async () => {
    if (!aiKeyConfigured) {
      setAiStatus({
        tone: 'error',
        text: pick('Önce API anahtarını kaydedin.', 'Save an API key first.'),
      });
      return;
    }
    setAiStatus({
      tone: 'info',
      text: pick('Bağlantı test ediliyor…', 'Testing connection…'),
    });
    try {
      const sampleText = pick('1 dilim ekmek', '1 slice of bread');
      const items = await parseMealText(sampleText, { timeoutMs: 15000 });
      const model = await getAiModel();
      setAiStatus({
        tone: 'success',
        text: pick(
          `AI çalışıyor · ${model} · ${items.length} öğe döndü`,
          `AI working · ${model} · ${items.length} item(s) returned`
        ),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : pick('Bilinmeyen hata', 'Unknown error');
      setAiStatus({ tone: 'error', text: message.slice(0, 200) });
    }
  };

  const handleSelectThemeMode = async (nextMode: ThemeMode) => {
    setThemeMode(nextMode);
    await saveAppSettings({ themeMode: nextMode });
  };

  const handleSelectLanguage = async (nextLanguage: LanguagePreference) => {
    setLanguagePreference(nextLanguage);
    await saveAppSettings({ language: nextLanguage });
  };

  const handleToggleHealthConnect = async () => {
    if (!healthConnectEnabled) {
      const granted = await requestHealthConnectPermissions();
      if (granted) {
        setHealthConnectEnabled(true);
        await saveAppSettings({ healthConnectEnabled: true });
        setCustomAlert({
          visible: true,
          type: 'success',
          title: pick('Başarılı', 'Success'),
          message: pick(
            'Health Connect entegrasyonu aktif edildi.',
            'Health Connect integration enabled.'
          ),
          onConfirm: () => setCustomAlert(null),
        });
      } else {
        setCustomAlert({
          visible: true,
          type: 'warning',
          title: pick('İzin Verilmedi', 'Permission Denied'),
          message: pick(
            'Health Connect entegrasyonu için gerekli izinler onaylanmadı.',
            'Required Health Connect permissions were not granted.'
          ),
          onConfirm: () => setCustomAlert(null),
        });
      }
    } else {
      setHealthConnectEnabled(false);
      await saveAppSettings({ healthConnectEnabled: false });
    }
  };

  const handleSyncAllHealthConnect = async () => {
    const hasPerm = await checkHealthConnectPermissions();
    if (!hasPerm) {
      const granted = await requestHealthConnectPermissions();
      if (!granted) {
        setCustomAlert({
          visible: true,
          type: 'danger',
          title: pick('Hata', 'Error'),
          message: pick(
            'Health Connect izinleri onaylanmadı.',
            'Health Connect permissions were not granted.'
          ),
          onConfirm: () => setCustomAlert(null),
        });
        return;
      }
    }

    setIsSyncingHC(true);
    try {
      const workouts = await getWorkouts();
      const res = await syncAllWorkoutsToHealthConnect(workouts);
      if (res.success === 0 && res.failed > 0) {
        setCustomAlert({
          visible: true,
          type: 'danger',
          title: pick('Aktarım Başarısız', 'Sync Failed'),
          message: pick(
            `${res.failed} antrenman Health Connect'e aktarılamadı.`,
            `${res.failed} workouts could not be synced to Health Connect.`
          ),
          onConfirm: () => setCustomAlert(null),
        });
      } else if (res.failed > 0) {
        setCustomAlert({
          visible: true,
          type: 'warning',
          title: pick('Kısmi Senkronizasyon', 'Partial Sync'),
          message: pick(
            `${res.success} antrenman aktarıldı, ${res.failed} antrenman aktarılamadı.`,
            `${res.success} workouts synced, ${res.failed} failed.`
          ),
          onConfirm: () => setCustomAlert(null),
        });
      } else {
        setCustomAlert({
          visible: true,
          type: 'success',
          title: pick('Senkronizasyon Tamamlandı', 'Sync Complete'),
          message: pick(
            `${res.success} antrenman ve yakılan kalori kaydı Health Connect'e başarıyla aktarıldı.`,
            `${res.success} workouts and calorie records synced to Health Connect.`
          ),
          onConfirm: () => setCustomAlert(null),
        });
      }
    } catch (e) {
      setCustomAlert({
        visible: true,
        type: 'danger',
        title: pick('Hata', 'Error'),
        message: pick(
          'Senkronizasyon sırasında bir hata oluştu.',
          'An error occurred during synchronization.'
        ),
        onConfirm: () => setCustomAlert(null),
      });
    } finally {
      setIsSyncingHC(false);
    }
  };

  const handleSaveAllSettings = async () => {
    await saveAppSettings({
      themeMode: mode,
      language: languagePreference,
      defaultRestSeconds,
      autoStartRestTimer,
      defaultRir,
      healthConnectEnabled,
      dailyKcalTarget: parseOptionalPositiveNumber(kcalTargetInput),
      dailyProteinTargetG: parseOptionalPositiveNumber(proteinTargetInput),
      bodyWeightKg: parseOptionalPositiveNumber(bodyWeightInput),
    });
    await clearCachedAIAnalysis();
    onDataReload();
    setSaveSuccess(true);
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => setSaveSuccess(false), 2000);
  };

  const handleExportJSON = async () => {
    const data = await exportFullDataJSON();
    setExportContent(data);
    setExportType('JSON');
    setShowExportModal(true);
  };

  const handleExportCSV = async () => {
    const data = await exportWorkoutsCSV();
    setExportContent(data);
    setExportType('CSV');
    setShowExportModal(true);
  };

  const handleCopyClipboard = async () => {
    try {
      let copied = false;
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(exportContent);
        copied = true;
      } else if (typeof document !== 'undefined') {
        const textArea = document.createElement('textarea');
        textArea.value = exportContent;
        document.body.appendChild(textArea);
        textArea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textArea);
      }

      if (copied) {
        setCustomAlert({
          visible: true,
          type: 'success',
          title: pick('Kopyalandı!', 'Copied!'),
          message: pick(
            `${exportType} verisi panoya kopyalandı.`,
            `${exportType} data copied to clipboard.`
          ),
          onConfirm: () => setCustomAlert(null),
        });
      } else {
        setCustomAlert({
          visible: true,
          type: 'info',
          title: pick('Bilgi', 'Info'),
          message: pick(
            'Metni aşağıdaki kutudan seçip kopyalayabilirsiniz.',
            'You can select and copy the text from the box below.'
          ),
          onConfirm: () => setCustomAlert(null),
        });
      }
    } catch {
      setCustomAlert({
        visible: true,
        type: 'info',
        title: pick('Bilgi', 'Info'),
        message: pick(
          'Metni aşağıdaki kutudan seçip kopyalayabilirsiniz.',
          'You can select and copy the text from the box below.'
        ),
        onConfirm: () => setCustomAlert(null),
      });
    }
  };

  const handleDownloadFile = async () => {
    try {
      const mimeType = exportType === 'JSON' ? 'application/json' : 'text/csv';
      const extension = exportType === 'JSON' ? 'json' : 'csv';
      const filename = `fithash_backup_${getLocalDateString()}.${extension}`;

      if (typeof document !== 'undefined') {
        const blob = new Blob([exportContent], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.setAttribute('download', filename);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      } else {
        const file = new File(Paths.document, filename);
        if (!file.exists) {
          file.create();
        }
        file.write(exportContent);
        const fileUri = file.uri;

        const isAvailable = await Sharing.isAvailableAsync();
        if (isAvailable) {
          await Sharing.shareAsync(fileUri, {
            mimeType,
            dialogTitle: pick(
              `${exportType} Yedeğini Kaydet veya Paylaş`,
              `Save or Share ${exportType} Backup`
            ),
            UTI: exportType === 'JSON' ? 'public.json' : 'public.comma-separated-values-text',
          });
        } else {
          setCustomAlert({
            visible: true,
            type: 'success',
            title: pick('Dosya Kaydedildi', 'File Saved'),
            message: pick(
              `Yedek dosyası cihaza kaydedildi:\n${fileUri}`,
              `Backup file saved to device:\n${fileUri}`
            ),
            onConfirm: () => setCustomAlert(null),
          });
        }
      }
    } catch (error) {
      console.error('Download/Share error:', error);
      setCustomAlert({
        visible: true,
        type: 'danger',
        title: pick('Hata', 'Error'),
        message: pick(
          'Yedek dosyası indirilirken bir sorun oluştu.',
          'An error occurred while downloading the backup file.'
        ),
        onConfirm: () => setCustomAlert(null),
      });
    }
  };

  const handlePickBackupFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/json', '*/*'],
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }

      const fileAsset = result.assets[0];
      const text = typeof document !== 'undefined'
        ? await (await fetch(fileAsset.uri)).text()
        : await new File(fileAsset.uri).text();

      if (!text || !text.trim()) {
        throw new Error(
          pick('Seçilen dosya boş veya okunamadı.', 'Selected file is empty or unreadable.')
        );
      }

      await importFullDataJSON(text.trim());
      setShowImportModal(false);
      setImportText('');
      onDataReload();
      setCustomAlert({
        visible: true,
        type: 'success',
        title: pick('Başarılı!', 'Success!'),
        message: pick(
          'Antrenman geçmişi, programlar, egzersizler ve rekorlar seçilen dosyadan başarıyla geri yüklendi.',
          'Workout history, routines, exercises, and records were restored from the selected file.'
        ),
        onConfirm: () => setCustomAlert(null),
      });
    } catch (error) {
      setCustomAlert({
        visible: true,
        type: 'danger',
        title: pick('Hata', 'Error'),
        message:
          error instanceof Error
            ? error.message
            : pick(
                'Yedek dosyası okunurken veya geri yüklenirken bir hata oluştu.',
                'An error occurred while reading or restoring the backup file.'
              ),
        onConfirm: () => setCustomAlert(null),
      });
    }
  };

  const handleImportSubmit = async () => {
    if (!importText.trim()) return;
    try {
      await importFullDataJSON(importText.trim());
      setShowImportModal(false);
      setImportText('');
      onDataReload();
      setCustomAlert({
        visible: true,
        type: 'success',
        title: pick('Başarılı!', 'Success!'),
        message: pick(
          'Antrenman geçmişi, programlar, egzersizler, rekorlar ve uygulama ayarları başarıyla geri yüklendi.',
          'Workout history, routines, exercises, records, and app settings were restored successfully.'
        ),
        onConfirm: () => setCustomAlert(null),
      });
    } catch (error) {
      setCustomAlert({
        visible: true,
        type: 'danger',
        title: pick('Hata', 'Error'),
        message:
          error instanceof Error
            ? error.message
            : pick(
                'Yedek dosyası içe aktarılırken bir hata oluştu.',
                'An error occurred while importing the backup file.'
              ),
        onConfirm: () => setCustomAlert(null),
      });
    }
  };

  const handleSyncWearable = async () => {
    try {
      const routines = await getRoutines();
      const settings = await getAppSettings();
      await syncRoutinesToWearable(routines, settings);
      setCustomAlert({
        visible: true,
        type: 'success',
        title: pick('Akıllı Saat Eşitlemesi', 'Smartwatch Sync'),
        message: pick(
          `${routines.length} antrenman rutini ve ayarlarınız akıllı saatinize aktarıldı.`,
          `${routines.length} workout routines and settings synced to your watch.`
        ),
        onConfirm: () => setCustomAlert(null),
      });
    } catch (error) {
      setCustomAlert({
        visible: true,
        type: 'danger',
        title: pick('Eşitleme Hatası', 'Sync Error'),
        message: pick(
          'Saatle bağlantı kurulamadı. Saatinizin Bluetooth ile bağlı olduğunu kontrol edin.',
          'Could not connect to watch. Make sure your watch is connected via Bluetooth.'
        ),
        onConfirm: () => setCustomAlert(null),
      });
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container} edges={['top', 'bottom', 'left', 'right']}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerTitleRow}>
            <Ionicons name="settings-outline" size={20} color={colors.textPrimary} />
            <Text style={styles.title}>{pick('Uygulama Ayarları', 'App Settings')}</Text>
          </View>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Ionicons name="close" size={18} color={colors.textPrimary} />
          </TouchableOpacity>
        </View>

        <ScrollView
          ref={scrollViewRef}
          style={styles.content}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={true}
          nestedScrollEnabled={true}
        >
          {/* SECTION 0: APPEARANCE & THEME SYSTEM */}
          <View style={styles.bentoSection}>
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons
                  name={mode === 'dark' ? 'moon-outline' : 'sunny-outline'}
                  size={16}
                  color={colors.primaryText}
                />
              </View>
              <View>
                <Text style={styles.sectionTitle}>
                  {pick('Görünüm & Tema Sistemi', 'Appearance & Theme')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick('Shadcn Koyu veya Swiss Açık arayüz modu', 'Shadcn Dark or Swiss Light interface mode')}
                </Text>
              </View>
            </View>

            <View style={styles.pillsRow}>
              <TouchableOpacity
                style={[styles.themeBtn, mode === 'dark' && styles.pillBtnSelected]}
                onPress={() => handleSelectThemeMode('dark')}
                activeOpacity={0.8}
              >
                <Ionicons
                  name="moon-outline"
                  size={15}
                  color={mode === 'dark' ? colors.primaryText : colors.textSecondary}
                />
                <Text style={[styles.pillBtnText, mode === 'dark' && styles.pillBtnTextSelected]}>
                  {pick('Koyu (Shadcn Zinc)', 'Dark (Shadcn Zinc)')}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.themeBtn, mode === 'light' && styles.pillBtnSelected]}
                onPress={() => handleSelectThemeMode('light')}
                activeOpacity={0.8}
              >
                <Ionicons
                  name="sunny-outline"
                  size={15}
                  color={mode === 'light' ? colors.primaryText : colors.textSecondary}
                />
                <Text style={[styles.pillBtnText, mode === 'light' && styles.pillBtnTextSelected]}>
                  {pick('Açık (Swiss Paper)', 'Light (Swiss Paper)')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* SECTION 0.5: LANGUAGE / DİL */}
          <View style={styles.bentoSection} testID="language-settings-section">
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="language-outline" size={16} color={colors.primaryText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>{pick('Dil / Language', 'Language')}</Text>
                <Text style={styles.sectionSub}>
                  {pick(
                    `Varsayılan olarak sistem dili (${systemDetectedLangLabel}) kullanılır`,
                    `Defaults to system language (${systemDetectedLangLabel})`
                  )}
                </Text>
              </View>
            </View>

            <View style={styles.pillsRow}>
              {(
                [
                  {
                    id: 'system' as LanguagePreference,
                    label: pick('Sistem', 'System'),
                    icon: 'phone-portrait-outline' as const,
                  },
                  {
                    id: 'tr' as LanguagePreference,
                    label: 'Türkçe',
                    icon: 'globe-outline' as const,
                  },
                  {
                    id: 'en' as LanguagePreference,
                    label: 'English',
                    icon: 'globe-outline' as const,
                  },
                ]
              ).map(opt => {
                const isSelected = languagePreference === opt.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[styles.themeBtn, isSelected && styles.pillBtnSelected]}
                    onPress={() => handleSelectLanguage(opt.id)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    testID={`language-option-${opt.id}`}
                  >
                    <Ionicons
                      name={opt.icon}
                      size={14}
                      color={isSelected ? colors.primaryText : colors.textSecondary}
                    />
                    <Text style={[styles.pillBtnText, isSelected && styles.pillBtnTextSelected]}>
                      {opt.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* SECTION 1: WORKOUT & TIMER PREFERENCES */}
          <View style={styles.bentoSection}>
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="timer-outline" size={16} color={colors.primaryText} />
              </View>
              <View>
                <Text style={styles.sectionTitle}>
                  {pick('Antrenman & Dinlenme Ayarları', 'Workout & Rest Settings')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick('Sayaç ve set varsayılan tercihleri', 'Default timer and set preferences')}
                </Text>
              </View>
            </View>

            {/* Default Rest Duration */}
            <Text style={styles.label}>
              {pick('Varsayılan Dinlenme Süresi (Saniye)', 'Default Rest Duration (Seconds)')}
            </Text>
            <View style={styles.pillsRow}>
              {REST_TIME_OPTIONS.map(sec => {
                const isSelected = defaultRestSeconds === sec;
                return (
                  <TouchableOpacity
                    key={sec}
                    style={[styles.pillBtn, isSelected && styles.pillBtnSelected]}
                    onPress={() => setDefaultRestSeconds(sec)}
                  >
                    <Text style={[styles.pillBtnText, isSelected && styles.pillBtnTextSelected]}>
                      {sec} {pick('sn', 's')}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Auto Start Rest Timer */}
            <Text style={styles.label}>
              {pick('Set Onayında Otomatik Dinlenme Sayacı', 'Auto-Start Rest Timer on Set Complete')}
            </Text>
            <View style={styles.pillsRow}>
              <TouchableOpacity
                style={[styles.pillBtn, autoStartRestTimer && styles.pillBtnSelected]}
                onPress={() => setAutoStartRestTimer(true)}
              >
                <Text style={[styles.pillBtnText, autoStartRestTimer && styles.pillBtnTextSelected]}>
                  {pick('Açık (Önerilen)', 'On (Recommended)')}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.pillBtn, !autoStartRestTimer && styles.pillBtnSelected]}
                onPress={() => setAutoStartRestTimer(false)}
              >
                <Text style={[styles.pillBtnText, !autoStartRestTimer && styles.pillBtnTextSelected]}>
                  {pick('Kapalı', 'Off')}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Default RIR */}
            <Text style={styles.label}>
              {pick('Varsayılan Hedef RIR (Tükeniş Mesafesi)', 'Default Target RIR (Reps in Reserve)')}
            </Text>
            <View style={styles.pillsRow}>
              {RIR_OPTIONS.map(rir => {
                const isSelected = defaultRir === rir;
                return (
                  <TouchableOpacity
                    key={rir}
                    style={[styles.pillBtn, isSelected && styles.pillBtnSelected]}
                    onPress={() => setDefaultRir(rir)}
                  >
                    <Text style={[styles.pillBtnText, isSelected && styles.pillBtnTextSelected]}>
                      RIR {rir}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

          </View>

          {/* SAVE ALL SETTINGS BUTTON */}
          <TouchableOpacity
            style={[styles.saveSettingsBtn, saveSuccess && styles.saveSettingsSuccess]}
            onPress={handleSaveAllSettings}
          >
            <Ionicons
              name={saveSuccess ? 'checkmark-circle' : 'save-outline'}
              size={18}
              color={colors.primaryText}
            />
            <Text style={styles.saveSettingsBtnText}>
              {saveSuccess
                ? pick('Ayarlar Kaydedildi!', 'Settings Saved!')
                : pick('Tüm Ayarları Kaydet', 'Save All Settings')}
            </Text>
          </TouchableOpacity>

          {/* SECTION: NUTRITION GOALS (Bugün / Beslenme / Analiz) */}
          <View style={styles.bentoSection}>
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="flag-outline" size={16} color={colors.primaryText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>
                  {pick('Beslenme Hedefleri', 'Nutrition Goals')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick(
                    'Beslenme sekmesindeki kalori/protein çubukları bu hedefleri kullanır. Boş bırakılan hedef için sayı uydurulmaz; sekmede "Hedef belirle" bağlantısı görünür.',
                    'Calorie and protein progress bars use these targets. Left blank, no target is guessed; a "Set goal" link appears instead.'
                  )}
                </Text>
              </View>
            </View>

            <View style={styles.goalsGrid}>
              <View style={styles.goalField}>
                <Text style={styles.label}>{pick('Günlük Kalori (kcal)', 'Daily Calories (kcal)')}</Text>
                <TextInput
                  style={styles.textField}
                  value={kcalTargetInput}
                  onChangeText={setKcalTargetInput}
                  placeholder="2200"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="numeric"
                  accessibilityLabel={pick('Günlük kalori hedefi', 'Daily calorie target')}
                />
              </View>
              <View style={styles.goalField}>
                <Text style={styles.label}>{pick('Günlük Protein (g)', 'Daily Protein (g)')}</Text>
                <TextInput
                  style={styles.textField}
                  value={proteinTargetInput}
                  onChangeText={setProteinTargetInput}
                  placeholder="160"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="numeric"
                  accessibilityLabel={pick('Günlük protein hedefi', 'Daily protein target')}
                />
              </View>
            </View>

            <View style={styles.goalField}>
              <Text style={styles.label}>{pick('Vücut Ağırlığı (kg)', 'Body Weight (kg)')}</Text>
              <TextInput
                style={styles.textField}
                value={bodyWeightInput}
                onChangeText={setBodyWeightInput}
                placeholder={pick('Protein hedefi için (isteğe bağlı)', 'For protein target (optional)')}
                placeholderTextColor={colors.textMuted}
                keyboardType="decimal-pad"
                accessibilityLabel={pick('Vücut ağırlığı', 'Body weight')}
              />
            </View>
          </View>

          {/* SECTION: FATSECRET ACCOUNT (DIRECT ON-DEVICE OAUTH1) */}
          <View
            style={[
              styles.bentoSection,
              highlightNutritionSection && styles.bentoSectionHighlighted,
            ]}
            onLayout={e => {
              nutritionSectionYRef.current = e.nativeEvent.layout.y;
              scrollToNutritionSection();
            }}
          >
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="nutrition-outline" size={16} color={colors.primaryText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>
                  {pick('FatSecret Hesabı', 'FatSecret Account')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick(
                    'Doğrudan cihazdan OAuth 1.0a ile bağlanır; kimlik bilgileri güvenli depoda saklanır.',
                    'Connects directly on-device via OAuth 1.0a; credentials are stored in secure storage.'
                  )}
                </Text>
              </View>
            </View>

            {fatSecretConnected ? (
              <View style={{ gap: 10 }}>
                <View
                  style={[
                    styles.connectionStatusBox,
                    {
                      backgroundColor: colors.pastel.greenBg,
                      borderColor: colors.pastel.green,
                    },
                  ]}
                >
                  <Ionicons
                    name="checkmark-circle"
                    size={16}
                    color={colors.pastel.green}
                  />
                  <Text
                    style={[
                      styles.connectionStatusText,
                      { color: colors.pastel.green, fontWeight: '700' },
                    ]}
                  >
                    {pick('Bağlı', 'Connected')}
                  </Text>
                </View>

                <TouchableOpacity
                  style={styles.connectionClearBtn}
                  onPress={handleDisconnectFatSecret}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                  accessibilityLabel={pick('Bağlantıyı kes', 'Disconnect')}
                >
                  <Ionicons name="unlink-outline" size={16} color={colors.textPrimary} />
                  <Text style={styles.connectionClearBtnText}>
                    {pick('Bağlantıyı kes', 'Disconnect')}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View>
                <Text style={styles.label}>Consumer Key</Text>
                <TextInput
                  style={styles.textField}
                  value={consumerKeyInput}
                  onChangeText={text => {
                    setConsumerKeyInput(text);
                    if (fatSecretStatus) setFatSecretStatus(null);
                  }}
                  placeholder="FatSecret Consumer Key"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!isConnectingFatSecret && !pendingRequestToken}
                  accessibilityLabel="Consumer Key"
                />

                <Text style={styles.label}>Consumer Secret</Text>
                <View style={styles.secretInputRow}>
                  <TextInput
                    style={styles.secretInputField}
                    value={consumerSecretInput}
                    onChangeText={text => {
                      setConsumerSecretInput(text);
                      if (fatSecretStatus) setFatSecretStatus(null);
                    }}
                    placeholder="FatSecret Consumer Secret"
                    placeholderTextColor={colors.textMuted}
                    secureTextEntry={!showConsumerSecret}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!isConnectingFatSecret && !pendingRequestToken}
                    accessibilityLabel="Consumer Secret"
                  />
                  <TouchableOpacity
                    style={styles.secretToggleBtn}
                    onPress={() => setShowConsumerSecret(prev => !prev)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel={
                      showConsumerSecret
                        ? pick('Consumer Secret gizle', 'Hide Consumer Secret')
                        : pick('Consumer Secret göster', 'Show Consumer Secret')
                    }
                  >
                    <Ionicons
                      name={showConsumerSecret ? 'eye-off-outline' : 'eye-outline'}
                      size={18}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                </View>

                {!pendingRequestToken ? (
                  <TouchableOpacity
                    style={[styles.connectionSaveBtn, { marginTop: 12 }]}
                    onPress={handleStartFatSecretConnect}
                    disabled={isConnectingFatSecret}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={pick('Bağlan', 'Connect')}
                  >
                    {isConnectingFatSecret ? (
                      <ActivityIndicator size="small" color={colors.primaryText} />
                    ) : (
                      <Ionicons name="link-outline" size={16} color={colors.primaryText} />
                    )}
                    <Text style={styles.connectionSaveBtnText}>
                      {isConnectingFatSecret
                        ? pick('İstek gönderiliyor...', 'Sending request...')
                        : pick('Bağlan', 'Connect')}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <View style={{ marginTop: 8 }}>
                    <Text style={styles.label}>
                      {pick('Doğrulama PIN Kodu', 'Verification PIN Code')}
                    </Text>
                    <TextInput
                      style={styles.textField}
                      value={pinInput}
                      onChangeText={text => {
                        setPinInput(text);
                        if (fatSecretStatus) setFatSecretStatus(null);
                      }}
                      placeholder={pick('FatSecret ekranındaki PIN', 'PIN from FatSecret screen')}
                      placeholderTextColor={colors.textMuted}
                      keyboardType="default"
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!isConnectingFatSecret}
                      accessibilityLabel={pick('Doğrulama PIN Kodu', 'Verification PIN Code')}
                    />

                    <View style={styles.connectionActionRow}>
                      <TouchableOpacity
                        style={styles.connectionSaveBtn}
                        onPress={handleSubmitFatSecretPin}
                        disabled={isConnectingFatSecret}
                        activeOpacity={0.8}
                      >
                        {isConnectingFatSecret ? (
                          <ActivityIndicator size="small" color={colors.primaryText} />
                        ) : (
                          <Ionicons
                            name="checkmark-circle-outline"
                            size={16}
                            color={colors.primaryText}
                          />
                        )}
                        <Text style={styles.connectionSaveBtnText}>
                          {isConnectingFatSecret
                            ? pick('Doğrulanıyor...', 'Verifying...')
                            : pick('PIN ile Bağlan', 'Connect with PIN')}
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={styles.connectionClearBtn}
                        onPress={() => {
                          setPendingRequestToken(null);
                          setPinInput('');
                          setFatSecretStatus(null);
                        }}
                        disabled={isConnectingFatSecret}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="close-outline" size={16} color={colors.textPrimary} />
                        <Text style={styles.connectionClearBtnText}>{pick('İptal', 'Cancel')}</Text>
                      </TouchableOpacity>
                    </View>

                    <TouchableOpacity
                      style={[styles.secondaryActionBtn, { marginTop: 8 }]}
                      onPress={() => {
                        Linking.openURL(pendingRequestToken.authUrl).catch(() => {});
                      }}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="open-outline" size={15} color={colors.textPrimary} />
                      <Text style={styles.secondaryActionBtnText}>
                        {pick('Yetkilendirme sayfasını tekrar aç', 'Re-open authorization page')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            {fatSecretStatus ? (
              <View
                style={[
                  styles.connectionStatusBox,
                  { marginTop: 10 },
                  fatSecretStatus.tone === 'success' && {
                    backgroundColor: colors.pastel.greenBg,
                    borderColor: colors.pastel.green,
                  },
                  fatSecretStatus.tone === 'error' && {
                    backgroundColor: colors.pastel.roseBg,
                    borderColor: colors.pastel.rose,
                  },
                  fatSecretStatus.tone === 'info' && {
                    backgroundColor: colors.pastel.blueBg,
                    borderColor: colors.pastel.blue,
                  },
                ]}
              >
                <Ionicons
                  name={
                    fatSecretStatus.tone === 'success'
                      ? 'checkmark-circle-outline'
                      : fatSecretStatus.tone === 'error'
                        ? 'alert-circle-outline'
                        : 'information-circle-outline'
                  }
                  size={15}
                  color={
                    fatSecretStatus.tone === 'success'
                      ? colors.pastel.green
                      : fatSecretStatus.tone === 'error'
                        ? colors.pastel.rose
                        : colors.pastel.blue
                  }
                />
                <Text
                  style={[
                    styles.connectionStatusText,
                    {
                      color:
                        fatSecretStatus.tone === 'success'
                          ? colors.pastel.green
                          : fatSecretStatus.tone === 'error'
                            ? colors.pastel.rose
                            : colors.pastel.blue,
                    },
                  ]}
                >
                  {fatSecretStatus.text}
                </Text>
              </View>
            ) : null}

            {/* ADVANCED OPT-IN PROXY TOGGLE (DEFAULT OFF) */}
            <View style={styles.advancedProxyDivider} />
            <View style={styles.advancedToggleRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.advancedToggleTitle}>
                  {pick('Gelişmiş - proxy kullan', 'Advanced — use proxy')}
                </Text>
                <Text style={styles.advancedToggleSub}>
                  {pick(
                    'Varsayılan olarak kapalıdır. Yalnızca özel bir proxy sunucusu kullanıyorsanız açın.',
                    'Off by default. Enable only if you run a custom proxy server.'
                  )}
                </Text>
              </View>
              <Switch
                value={useProxyMode}
                onValueChange={handleToggleUseProxyMode}
                trackColor={{ false: colors.border, true: colors.primary }}
                thumbColor={colors.surface}
                accessibilityLabel={pick('Gelişmiş - proxy kullan', 'Advanced — use proxy')}
              />
            </View>

            {useProxyMode ? (
              <View style={{ marginTop: 10 }}>
                {!hasRuntimeOverride && envFallbackUrl ? (
                  <Text style={styles.connectionHintText}>
                    {pick(
                      `Varsayılan derleme adresi aktif: ${envFallbackUrl}`,
                      `Default build URL active: ${envFallbackUrl}`
                    )}
                  </Text>
                ) : null}

                <Text style={styles.label}>{pick('Proxy adresi', 'Proxy URL')}</Text>
                <TextInput
                  style={styles.textField}
                  value={proxyUrlInput}
                  onChangeText={text => {
                    setProxyUrlInput(text);
                    if (connectionStatus) setConnectionStatus(null);
                  }}
                  placeholder="http://192.168.0.3:8790"
                  placeholderTextColor={colors.textMuted}
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  accessibilityLabel={pick('Proxy adresi', 'Proxy URL')}
                />

                <Text style={styles.label}>{pick('API anahtarı', 'API key')}</Text>
                <View style={styles.secretInputRow}>
                  <TextInput
                    style={styles.secretInputField}
                    value={apiKeyInput}
                    onChangeText={text => {
                      setApiKeyInput(text);
                      if (connectionStatus) setConnectionStatus(null);
                    }}
                    placeholder={pick('İsteğe bağlı (boş bırakılabilir)', 'Optional (may be left blank)')}
                    placeholderTextColor={colors.textMuted}
                    secureTextEntry={!showApiKey}
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel={pick('API anahtarı', 'API key')}
                  />
                  <TouchableOpacity
                    style={styles.secretToggleBtn}
                    onPress={() => setShowApiKey(prev => !prev)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel={
                      showApiKey
                        ? pick('API anahtarını gizle', 'Hide API key')
                        : pick('API anahtarını göster', 'Show API key')
                    }
                  >
                    <Ionicons
                      name={showApiKey ? 'eye-off-outline' : 'eye-outline'}
                      size={18}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                </View>

                {connectionStatus ? (
                  <View
                    style={[
                      styles.connectionStatusBox,
                      connectionStatus.tone === 'success' && {
                        backgroundColor: colors.pastel.greenBg,
                        borderColor: colors.pastel.green,
                      },
                      connectionStatus.tone === 'error' && {
                        backgroundColor: colors.pastel.roseBg,
                        borderColor: colors.pastel.rose,
                      },
                      connectionStatus.tone === 'info' && {
                        backgroundColor: colors.pastel.blueBg,
                        borderColor: colors.pastel.blue,
                      },
                    ]}
                  >
                    <Ionicons
                      name={
                        connectionStatus.tone === 'success'
                          ? 'checkmark-circle-outline'
                          : connectionStatus.tone === 'error'
                            ? 'alert-circle-outline'
                            : 'information-circle-outline'
                      }
                      size={15}
                      color={
                        connectionStatus.tone === 'success'
                          ? colors.pastel.green
                          : connectionStatus.tone === 'error'
                            ? colors.pastel.rose
                            : colors.pastel.blue
                      }
                    />
                    <Text
                      style={[
                        styles.connectionStatusText,
                        {
                          color:
                            connectionStatus.tone === 'success'
                              ? colors.pastel.green
                              : connectionStatus.tone === 'error'
                                ? colors.pastel.rose
                                : colors.pastel.blue,
                        },
                      ]}
                    >
                      {connectionStatus.text}
                    </Text>
                  </View>
                ) : null}

                <TouchableOpacity
                  style={styles.secondaryActionBtn}
                  onPress={handleTestNutritionConnection}
                  disabled={isTestingConnection}
                  activeOpacity={0.8}
                >
                  {isTestingConnection ? (
                    <ActivityIndicator size="small" color={colors.textPrimary} />
                  ) : (
                    <Ionicons name="pulse-outline" size={16} color={colors.textPrimary} />
                  )}
                  <Text style={styles.secondaryActionBtnText}>
                    {isTestingConnection
                      ? pick('Test ediliyor...', 'Testing...')
                      : pick('Bağlantıyı test et', 'Test connection')}
                  </Text>
                </TouchableOpacity>

                <View style={styles.connectionActionRow}>
                  <TouchableOpacity
                    style={styles.connectionSaveBtn}
                    onPress={handleSaveNutritionConnection}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="save-outline" size={16} color={colors.primaryText} />
                    <Text style={styles.connectionSaveBtnText}>{pick('Kaydet', 'Save')}</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.connectionClearBtn}
                    onPress={handleClearNutritionConnection}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="trash-outline" size={16} color={colors.textPrimary} />
                    <Text style={styles.connectionClearBtnText}>{pick('Temizle', 'Clear')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </View>

          {/* SECTION: AI MEAL LOGGING (ON-DEVICE GEMINI KEY) */}
          <View style={styles.bentoSection} testID="ai-meal-logging-section">
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="sparkles-outline" size={16} color={colors.primaryText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>
                  {pick('AI ile yemek kaydı', 'AI Meal Logging')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick('Anahtar yalnızca bu cihazda saklanır.', 'Your key is stored only on this device.')}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.connectionStatusBox,
                aiKeyConfigured
                  ? {
                      backgroundColor: colors.pastel.greenBg,
                      borderColor: colors.pastel.green,
                    }
                  : {
                      backgroundColor: colors.surfaceSubtle,
                      borderColor: colors.border,
                    },
              ]}
            >
              <Ionicons
                name={aiKeyConfigured ? 'checkmark-circle' : 'key-outline'}
                size={15}
                color={aiKeyConfigured ? colors.pastel.green : colors.textMuted}
              />
              <Text
                style={[
                  styles.connectionStatusText,
                  {
                    color: aiKeyConfigured ? colors.pastel.green : colors.textSecondary,
                    fontWeight: '700',
                  },
                ]}
              >
                {aiKeyConfigured
                  ? pick('Anahtar tanımlı', 'Key configured')
                  : pick('Anahtar yok', 'No key set')}
              </Text>
            </View>

            <Text style={styles.label}>{pick('API anahtarı', 'API key')}</Text>
            <View style={styles.secretInputRow}>
              <TextInput
                style={styles.secretInputField}
                value={aiKeyInput}
                onChangeText={text => {
                  setAiKeyInput(text);
                  if (aiStatus) setAiStatus(null);
                }}
                placeholder={
                  aiKeyConfigured
                    ? pick('Yeni anahtar girin (değiştirmek için)', 'Enter new key (to replace)')
                    : pick('Gemini API anahtarı', 'Gemini API key')
                }
                placeholderTextColor={colors.textMuted}
                secureTextEntry={!showAiKey}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={pick('AI API anahtarı', 'AI API key')}
                testID="ai-key-input"
              />
              <TouchableOpacity
                style={styles.secretToggleBtn}
                onPress={() => setShowAiKey(prev => !prev)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={
                  showAiKey
                    ? pick('API anahtarını gizle', 'Hide API key')
                    : pick('API anahtarını göster', 'Show API key')
                }
              >
                <Ionicons
                  name={showAiKey ? 'eye-off-outline' : 'eye-outline'}
                  size={18}
                  color={colors.textSecondary}
                />
              </TouchableOpacity>
            </View>

            <Text style={styles.label}>Model</Text>
            <TextInput
              style={styles.textField}
              value={aiModelInput}
              onChangeText={text => {
                setAiModelInput(text);
                if (aiStatus) setAiStatus(null);
              }}
              placeholder={DEFAULT_AI_MODEL}
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              accessibilityLabel={pick('AI model adı', 'AI model name')}
              testID="ai-model-input"
            />

            {aiStatus ? (
              <View
                style={[
                  styles.connectionStatusBox,
                  { marginTop: 10 },
                  aiStatus.tone === 'success' && {
                    backgroundColor: colors.pastel.greenBg,
                    borderColor: colors.pastel.green,
                  },
                  aiStatus.tone === 'error' && {
                    backgroundColor: colors.pastel.roseBg,
                    borderColor: colors.pastel.rose,
                  },
                  aiStatus.tone === 'info' && {
                    backgroundColor: colors.pastel.blueBg,
                    borderColor: colors.pastel.blue,
                  },
                ]}
              >
                <Ionicons
                  name={
                    aiStatus.tone === 'success'
                      ? 'checkmark-circle-outline'
                      : aiStatus.tone === 'error'
                        ? 'alert-circle-outline'
                        : 'information-circle-outline'
                  }
                  size={15}
                  color={
                    aiStatus.tone === 'success'
                      ? colors.pastel.green
                      : aiStatus.tone === 'error'
                        ? colors.pastel.rose
                        : colors.pastel.blue
                  }
                />
                <Text
                  style={[
                    styles.connectionStatusText,
                    {
                      color:
                        aiStatus.tone === 'success'
                          ? colors.pastel.green
                          : aiStatus.tone === 'error'
                            ? colors.pastel.rose
                            : colors.pastel.blue,
                    },
                  ]}
                >
                  {aiStatus.text}
                </Text>
              </View>
            ) : null}

            <View style={styles.connectionActionRow}>
              <TouchableOpacity
                style={styles.connectionSaveBtn}
                onPress={handleSaveAiSettings}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={pick('AI ayarlarını kaydet', 'Save AI settings')}
                testID="ai-settings-save"
              >
                <Ionicons name="save-outline" size={16} color={colors.primaryText} />
                <Text style={styles.connectionSaveBtnText}>{pick('Kaydet', 'Save')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.connectionClearBtn}
                onPress={handleClearAiSettings}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={pick('AI anahtarını temizle', 'Clear AI key')}
                testID="ai-settings-clear"
              >
                <Ionicons name="trash-outline" size={16} color={colors.textPrimary} />
                <Text style={styles.connectionClearBtnText}>{pick('Temizle', 'Clear')}</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.connectionSaveBtn, { marginTop: 10, justifyContent: 'center' }]}
              onPress={handleTestAiConnection}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={pick('AI bağlantısını test et', 'Test AI connection')}
              testID="ai-settings-test"
            >
              <Ionicons name="pulse-outline" size={16} color={colors.primaryText} />
              <Text style={styles.connectionSaveBtnText}>
                {pick('Bağlantıyı test et', 'Test connection')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* SECTION: HEALTH CONNECT */}
          <View style={styles.bentoSection}>
            <View style={styles.sectionTitleRow}>
              <View style={[styles.iconCircle, { backgroundColor: colors.success }]}>
                <Ionicons name="fitness-outline" size={16} color={colors.primaryText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>
                  {pick('Health Connect Entegrasyonu', 'Health Connect Integration')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick(
                    'Yakılan kalori ve antrenman geçmişini senkronize et',
                    'Sync burned calories and workout history'
                  )}
                </Text>
              </View>
            </View>

            <TouchableOpacity
              style={[
                styles.modelCard,
                healthConnectEnabled && styles.modelCardSelected,
                { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14 },
              ]}
              onPress={handleToggleHealthConnect}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Ionicons
                  name={healthConnectEnabled ? 'checkmark-circle' : 'ellipse-outline'}
                  size={20}
                  color={healthConnectEnabled ? colors.primary : colors.textMuted}
                />
                <View>
                  <Text style={[styles.modelName, healthConnectEnabled && styles.modelNameSelected]}>
                    Health Connect {healthConnectEnabled ? pick('Aktif', 'Enabled') : pick('Pasif', 'Disabled')}
                  </Text>
                  <Text style={{ fontSize: 12, color: colors.textMuted }}>
                    {healthConnectEnabled
                      ? pick('Otomatik senkronize edilir', 'Syncs automatically')
                      : pick('Dokunarak izin verin', 'Tap to grant permissions')}
                  </Text>
                </View>
              </View>
              <Ionicons
                name="logo-android"
                size={20}
                color={healthConnectEnabled ? colors.primary : colors.textMuted}
              />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.importBtn, { marginTop: 12, backgroundColor: colors.success }]}
              onPress={handleSyncAllHealthConnect}
              disabled={isSyncingHC}
            >
              <Ionicons name="sync" size={16} color={colors.primaryText} />
              <Text style={styles.importBtnText}>
                {isSyncingHC
                  ? pick('Aktarılıyor...', 'Syncing...')
                  : pick("Tüm Geçmişi Health Connect'e Aktar", 'Sync All History to Health Connect')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* SECTION: WEAR OS WATCH SYNC */}
          <View style={styles.bentoSection}>
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="watch-outline" size={16} color={colors.primaryText} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.sectionTitle}>
                  {pick('Wear OS Akıllı Saat Senkronizasyonu', 'Wear OS Smartwatch Sync')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick(
                    'Rutinlerinizi ve sayaç ayarlarınızı saatinize aktarın',
                    'Transfer your routines and timer settings to your watch'
                  )}
                </Text>
              </View>
            </View>

            <TouchableOpacity
              style={[styles.importBtn, { marginTop: 12 }]}
              onPress={handleSyncWearable}
              activeOpacity={0.8}
            >
              <Ionicons name="refresh" size={16} color={colors.primaryText} />
              <Text style={styles.importBtnText}>
                {pick('Rutinleri Saate Şimdi Eşitle', 'Sync Routines to Watch Now')}
              </Text>
            </TouchableOpacity>
          </View>

          {/* SECTION 3: DATA BACKUP & EXPORT / IMPORT */}
          <View style={styles.bentoSection}>
            <View style={styles.sectionTitleRow}>
              <View style={styles.iconCircle}>
                <Ionicons name="swap-horizontal" size={16} color={colors.primaryText} />
              </View>
              <View>
                <Text style={styles.sectionTitle}>
                  {pick('Veri Yedekleme & Aktarım', 'Data Backup & Transfer')}
                </Text>
                <Text style={styles.sectionSub}>
                  {pick(
                    'Antrenman geçmişinizi dışa aktarın veya geri yükleyin',
                    'Export or restore your workout history'
                  )}
                </Text>
              </View>
            </View>

            {/* Action Buttons Grid */}
            <View style={styles.exportGrid}>
              <TouchableOpacity
                style={styles.exportCardBtn}
                onPress={handleExportJSON}
              >
                <Ionicons name="document-text-outline" size={20} color={colors.textPrimary} />
                <Text style={styles.exportCardTitle}>{pick('JSON Dışa Aktar', 'Export JSON')}</Text>
                <Text style={styles.exportCardSub}>{pick('Tam sistem yedeği al', 'Full system backup')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.exportCardBtn}
                onPress={handleExportCSV}
              >
                <Ionicons name="grid-outline" size={20} color={colors.textPrimary} />
                <Text style={styles.exportCardTitle}>{pick('CSV Dışa Aktar', 'Export CSV')}</Text>
                <Text style={styles.exportCardSub}>{pick('Excel / Tablo formatı', 'Excel / Spreadsheet')}</Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.importBtn}
              onPress={() => setShowImportModal(true)}
            >
              <Ionicons name="cloud-upload-outline" size={16} color={colors.primaryText} />
              <Text style={styles.importBtnText}>
                {pick('Yedekten Geri Yükle (JSON İçe Aktar)', 'Restore from Backup (Import JSON)')}
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>

        {/* EXPORT CONTENT DISPLAY MODAL */}
        {showExportModal && (
          <Modal visible transparent animationType="slide" onRequestClose={() => setShowExportModal(false)}>
            <View style={styles.overlay}>
              <View style={[styles.modalContainer, { paddingBottom: Math.max(insets.bottom, 16) + 16 }]}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>
                    {pick(`${exportType} Dışa Aktarılan Veri`, `Exported ${exportType} Data`)}
                  </Text>
                  <TouchableOpacity onPress={() => setShowExportModal(false)} style={styles.closeBtn}>
                    <Ionicons name="close" size={18} color={colors.textPrimary} />
                  </TouchableOpacity>
                </View>

                <ScrollView style={styles.codeScroll}>
                  <TextInput
                    style={styles.codeText}
                    multiline
                    selectTextOnFocus
                    value={exportContent}
                    onChangeText={() => {}}
                  />
                </ScrollView>

                <View style={styles.modalFooterRow}>
                  <TouchableOpacity
                    style={styles.downloadFileBtn}
                    onPress={handleDownloadFile}
                  >
                    <Ionicons name="download-outline" size={16} color={colors.primaryText} />
                    <Text style={styles.downloadFileBtnText}>
                      {pick(
                        `Dosya Olarak İndir (.${exportType.toLowerCase()})`,
                        `Download File (.${exportType.toLowerCase()})`
                      )}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.copyBtn}
                    onPress={handleCopyClipboard}
                  >
                    <Ionicons name="copy-outline" size={16} color={colors.textPrimary} />
                    <Text style={styles.copyBtnText}>{pick('Kopyala', 'Copy')}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>
        )}

        {/* IMPORT JSON PASTE MODAL */}
        {showImportModal && (
          <Modal visible transparent animationType="slide" onRequestClose={() => setShowImportModal(false)}>
            <View style={styles.overlay}>
              <View style={[styles.modalContainer, { paddingBottom: Math.max(insets.bottom, 16) + 16 }]}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>
                    {pick('JSON Yedeği İçe Aktar', 'Import JSON Backup')}
                  </Text>
                  <TouchableOpacity onPress={() => setShowImportModal(false)} style={styles.closeBtn}>
                    <Ionicons name="close" size={18} color={colors.textPrimary} />
                  </TouchableOpacity>
                </View>

                <Text style={styles.importInstruction}>
                  {pick(
                    'Daha önce dışa aktardığınız JSON yedek metnini aşağıdaki alana yapıştırın:',
                    'Paste your previously exported JSON backup text into the field below:'
                  )}
                </Text>

                <View style={{ gap: 10, marginTop: 4 }}>
                  <TouchableOpacity
                    style={styles.pickFileBtn}
                    onPress={handlePickBackupFile}
                  >
                    <Ionicons name="folder-open-outline" size={16} color={colors.primaryText} />
                    <Text style={styles.pickFileBtnText}>
                      {pick('Dosyadan Seç (.json)', 'Pick File (.json)')}
                    </Text>
                  </TouchableOpacity>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 4 }}>
                    <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
                    <Text style={{ fontSize: 11, color: colors.textMuted, fontWeight: '600' }}>
                      {pick('VEYA METİN YAPIŞTIR', 'OR PASTE TEXT')}
                    </Text>
                    <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
                  </View>
                </View>

                <TextInput
                  style={styles.importInput}
                  multiline
                  placeholder='{"version": "1.0.0", "workouts": [...]}'
                  placeholderTextColor={colors.textMuted}
                  value={importText}
                  onChangeText={setImportText}
                />

                <View style={styles.modalFooter}>
                  <TouchableOpacity
                    style={styles.restoreSubmitBtn}
                    onPress={handleImportSubmit}
                  >
                    <Ionicons name="checkmark-circle-outline" size={18} color={colors.primaryText} />
                    <Text style={styles.restoreSubmitText}>
                      {pick('Verileri Geri Yükle', 'Restore Data')}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </Modal>
        )}
        {customAlert && <CustomAlertModal {...customAlert} />}
      </SafeAreaView>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 14,
      backgroundColor: colors.surface,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    headerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    title: {
      fontSize: 18,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.3,
    },
    closeBtn: {
      width: 32,
      height: 32,
      borderRadius: 6,
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    content: {
      flex: 1,
    },
    scrollContent: {
      padding: 16,
      paddingBottom: 60,
      gap: 14,
      flexGrow: 1,
    },
    bentoSection: {
      backgroundColor: colors.surface,
      borderRadius: 8,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 12,
    },
    bentoSectionHighlighted: {
      borderColor: colors.primary,
    },
    sectionTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    iconCircle: {
      width: 34,
      height: 34,
      borderRadius: 6,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sectionTitle: {
      fontSize: 15,
      fontWeight: '800',
      color: colors.textPrimary,
      letterSpacing: -0.2,
    },
    sectionSub: {
      fontSize: 11,
      color: colors.textSecondary,
    },
    label: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
      marginTop: 4,
    },
    connectionHintText: {
      fontSize: 11,
      color: colors.textMuted,
    },
    textField: {
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: colors.textPrimary,
      fontSize: 13,
    },
    goalsGrid: {
      flexDirection: 'row',
      gap: 10,
    },
    goalField: {
      flex: 1,
      gap: 4,
    },
    secretInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingLeft: 12,
      paddingRight: 8,
    },
    secretInputField: {
      flex: 1,
      paddingVertical: 10,
      color: colors.textPrimary,
      fontSize: 13,
    },
    secretToggleBtn: {
      padding: 6,
      alignItems: 'center',
      justifyContent: 'center',
    },
    connectionStatusBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderWidth: 1,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    connectionStatusText: {
      flex: 1,
      fontSize: 12,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    secondaryActionBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: 11,
      borderRadius: 6,
    },
    secondaryActionBtnText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    connectionActionRow: {
      flexDirection: 'row',
      gap: 10,
    },
    connectionSaveBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      paddingVertical: 11,
      borderRadius: 6,
    },
    connectionSaveBtnText: {
      color: colors.primaryText,
      fontSize: 13,
      fontWeight: '800',
    },
    connectionClearBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: 11,
      borderRadius: 6,
    },
    connectionClearBtnText: {
      color: colors.textPrimary,
      fontSize: 13,
      fontWeight: '700',
    },
    pillsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    themeBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: colors.surfaceSubtle,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
    },
    pillBtn: {
      backgroundColor: colors.surfaceSubtle,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.border,
    },
    pillBtnSelected: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    pillBtnText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    pillBtnTextSelected: {
      color: colors.primaryText,
      fontWeight: '700',
    },
    modelCard: {
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 8,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    modelCardSelected: {
      backgroundColor: colors.primaryGlow,
      borderColor: colors.borderDark,
    },
    modelName: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    modelNameSelected: {
      color: colors.textPrimary,
    },
    saveSettingsBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.primary,
      paddingVertical: 13,
      borderRadius: 6,
      marginVertical: 2,
    },
    saveSettingsSuccess: {
      backgroundColor: colors.success,
    },
    saveSettingsBtnText: {
      color: colors.primaryText,
      fontSize: 14,
      fontWeight: '800',
    },
    exportGrid: {
      flexDirection: 'row',
      gap: 10,
    },
    exportCardBtn: {
      flex: 1,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 8,
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 4,
      alignItems: 'flex-start',
    },
    exportCardTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
      marginTop: 4,
    },
    exportCardSub: {
      fontSize: 11,
      color: colors.textSecondary,
    },
    importBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: colors.primary,
      paddingVertical: 13,
      borderRadius: 6,
      marginTop: 4,
    },
    importBtnText: {
      color: colors.primaryText,
      fontSize: 13,
      fontWeight: '800',
    },
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.65)',
      justifyContent: 'flex-end',
    },
    modalContainer: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 10,
      borderTopRightRadius: 10,
      maxHeight: '80%',
      padding: 20,
      borderWidth: 1,
      borderColor: colors.border,
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: 14,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    modalTitle: {
      fontSize: 16,
      fontWeight: '800',
      color: colors.textPrimary,
    },
    codeScroll: {
      maxHeight: 250,
      marginVertical: 14,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 8,
      padding: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    codeText: {
      color: colors.textPrimary,
      fontSize: 12,
      fontFamily: 'monospace',
    },
    modalFooterRow: {
      flexDirection: 'row',
      gap: 10,
      paddingTop: 8,
    },
    downloadFileBtn: {
      flex: 2,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 13,
      borderRadius: 6,
    },
    downloadFileBtnText: {
      color: colors.primaryText,
      fontWeight: '800',
      fontSize: 13,
    },
    copyBtn: {
      flex: 1,
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 13,
      borderRadius: 6,
    },
    copyBtnText: {
      color: colors.textPrimary,
      fontWeight: '700',
      fontSize: 13,
    },
    modalFooter: {
      paddingTop: 8,
    },
    importInstruction: {
      fontSize: 13,
      color: colors.textSecondary,
      marginVertical: 10,
    },
    pickFileBtn: {
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 12,
      borderRadius: 6,
    },
    pickFileBtnText: {
      color: colors.primaryText,
      fontWeight: '800',
      fontSize: 13,
    },
    importInput: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      padding: 12,
      height: 140,
      textAlignVertical: 'top',
      color: colors.textPrimary,
      fontSize: 12,
      fontFamily: 'monospace',
      marginBottom: 14,
    },
    restoreSubmitBtn: {
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 13,
      borderRadius: 6,
    },
    restoreSubmitText: {
      color: colors.primaryText,
      fontWeight: '800',
      fontSize: 14,
    },
    advancedProxyDivider: {
      height: 1,
      backgroundColor: colors.border,
      marginTop: 16,
      marginBottom: 12,
    },
    advancedToggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    advancedToggleTitle: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    advancedToggleSub: {
      fontSize: 11,
      color: colors.textMuted,
      marginTop: 2,
    },
  });
