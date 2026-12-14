import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeColors, useTheme } from '../theme';
import { translateMealType, useI18n } from '../i18n';
import {
  COMPOSER_MEAL_ORDER,
  COMPOSER_MIN_TOUCH_TARGET,
  DiaryDay,
  DiaryEntry,
  EditFoodEntryResponse,
  EntryEditModel,
  FatSecretClient,
  MealType,
  computeEditedEntryPreview,
  deriveEntryEditModel,
  editDiaryEntry,
  getNutritionStoreForClient,
  isGramBasedServing,
  isMlBasedServing,
  mapFatSecretErrorToTurkish,
  mlToUnits,
  unitDisplayLabel,
} from '../services/fatsecret';

export interface EditFoodEntryModalProps {
  visible: boolean;
  entry: DiaryEntry | null;
  date: string;
  client: FatSecretClient;
  onClose: () => void;
  /** Destructive delete entry point (single visible delete affordance lives here). */
  onRequestDelete?: (entry: DiaryEntry) => void;
  onSaved: (result: {
    edit: EditFoodEntryResponse;
    day: DiaryDay;
    amountLabel: string;
    entryName: string;
  }) => void;
}

function formatDecimal(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

export const EditFoodEntryModal: React.FC<EditFoodEntryModalProps> = ({
  visible,
  entry,
  date,
  client,
  onClose,
  onRequestDelete,
  onSaved,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const store = useMemo(() => getNutritionStoreForClient(client), [client]);

  const [model, setModel] = useState<EntryEditModel | null>(null);
  const [amountText, setAmountText] = useState<string>('');
  const [selectedMeal, setSelectedMeal] = useState<MealType>('Lunch');
  const [isHydrating, setIsHydrating] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || !entry) {
      setModel(null);
      setAmountText('');
      setErrorText(null);
      setIsHydrating(false);
      setIsSaving(false);
      return;
    }

    let active = true;
    setSelectedMeal(entry.meal);
    setErrorText(null);
    setIsSaving(false);

    // Immediately show an initial model derived from the diary entry so the input is prefilled with zero lag.
    const immediateModel = deriveEntryEditModel(entry, null);
    setModel(immediateModel);
    setAmountText(formatDecimal(immediateModel.initialAmount));

    // Hydrate authoritative serving metadata (from permanent store cache or network) for exact serving math.
    if (entry.foodId) {
      setIsHydrating(true);
      store
        .getFood(entry.foodId)
        .then(foodDetail => {
          if (!active) return;
          const hydrated = deriveEntryEditModel(entry, foodDetail);
          setModel(hydrated);
          setAmountText(prev => {
            const parsedPrev = Number(prev.replace(',', '.'));
            // Only overwrite if user hasn't started editing away from the initial estimate.
            if (
              !prev ||
              (Number.isFinite(parsedPrev) &&
                Math.abs(parsedPrev - immediateModel.initialAmount) < 0.01)
            ) {
              return formatDecimal(hydrated.initialAmount);
            }
            return prev;
          });
        })
        .catch(() => {
          // Keep the synthetic serving fallback when offline; never crash or block editing.
        })
        .finally(() => {
          if (active) setIsHydrating(false);
        });
    }

    return () => {
      active = false;
    };
  }, [visible, entry, store]);

  const parsedAmount = useMemo(() => {
    const cleaned = amountText.trim().replace(',', '.');
    if (!cleaned) return 0;
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }, [amountText]);

  const preview = useMemo(() => {
    if (!model) {
      return {
        macros: { calories: 0, protein: 0, carbs: 0, fat: 0 },
        convertedUnits: null,
        conversionError: null,
      };
    }
    return computeEditedEntryPreview(model, parsedAmount);
  }, [model, parsedAmount]);

  const hasChanged = useMemo(() => {
    if (!model || !entry) return false;
    const mealChanged = selectedMeal !== entry.meal;
    const amountChanged = Math.abs(parsedAmount - model.initialAmount) >= 0.05;
    return mealChanged || amountChanged;
  }, [model, entry, selectedMeal, parsedAmount]);

  const canSave =
    Boolean(entry && model) &&
    parsedAmount > 0 &&
    !preview.conversionError &&
    hasChanged &&
    !isSaving;

  const displayUnitLabel = useMemo(() => {
    if (!model) return 'g';
    if (model.inputMode === 'grams') {
      return model.isMlOnly ? 'ml' : 'g';
    }
    if (language === 'en') {
      const raw = (model.unitLabel || '').trim();
      return raw && raw !== 'g' && raw !== 'ml' ? raw : 'serving';
    }
    const mapped = unitDisplayLabel(model.unitLabel);
    if (mapped && mapped !== 'g' && mapped !== 'ml') return mapped;
    return 'porsiyon';
  }, [model, language]);

  const isServingMode = model?.inputMode === 'count';

  const conversionHint = useMemo(() => {
    if (!model || model.inputMode !== 'grams' || isGramBasedServing(model.serving)) {
      return null;
    }
    const unitDesc =
      language === 'tr'
        ? (() => {
            const rawDesc = unitDisplayLabel(model.serving.measurementDescription);
            return rawDesc && rawDesc !== 'g' && rawDesc !== 'ml' ? rawDesc : 'porsiyon';
          })()
        : (() => {
            const raw = (model.serving.measurementDescription || '').trim();
            return raw && raw !== 'g' && raw !== 'ml' ? raw : 'serving';
          })();

    if (model.isMlOnly) {
      if (isMlBasedServing(model.serving) && (model.serving.metricAmount ?? 0) <= 1.01) {
        return null;
      }
      if (parsedAmount <= 0) return null;
      try {
        const units = mlToUnits(parsedAmount, model.serving);
        return `≈ ${formatDecimal(units)} ${unitDesc}`;
      } catch {
        return null;
      }
    }

    if (preview.convertedUnits === null) return null;
    return `≈ ${formatDecimal(preview.convertedUnits)} ${unitDesc}`;
  }, [model, parsedAmount, preview.convertedUnits, language]);

  const handleAmountChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.,]/g, '');
    setAmountText(cleaned);
    setErrorText(null);
  };

  const handleSave = async () => {
    if (!entry || !model || !canSave) return;
    Keyboard.dismiss();
    setIsSaving(true);
    setErrorText(null);

    try {
      const result = await editDiaryEntry({
        entry,
        model,
        amount: parsedAmount,
        meal: selectedMeal,
        date,
        client,
        store,
      });

      onSaved({
        edit: result.edit,
        day: result.day,
        amountLabel: `${formatDecimal(parsedAmount)} ${displayUnitLabel}`,
        entryName: entry.name,
      });
    } catch (err) {
      const copy = mapFatSecretErrorToTurkish(err);
      setErrorText(`${copy.title}. ${copy.body}`);
    } finally {
      setIsSaving(false);
    }
  };

  if (!visible || !entry || !model) {
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!isSaving) onClose();
      }}
    >
      <View style={styles.scrim}>
        <TouchableOpacity
          style={styles.scrimBackdrop}
          activeOpacity={1}
          disabled={isSaving}
          onPress={onClose}
        />

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.sheetOuter}
        >
          <View
            style={[
              styles.sheet,
              { paddingBottom: Math.max(insets.bottom, 18) },
            ]}
          >
            {/* Drag Handle */}
            <View style={styles.handleWrap}>
              <View style={styles.handle} />
            </View>

            {/* Header */}
            <View style={styles.headerRow}>
              <View style={styles.headerTitleCol}>
                <Text style={styles.sheetTitle} numberOfLines={2}>
                  {entry.name}
                </Text>
                <View style={styles.currentMetaRow}>
                  {entry.brandName ? (
                    <View style={styles.brandChip}>
                      <Text style={styles.brandChipText} numberOfLines={1}>
                        {entry.brandName}
                      </Text>
                    </View>
                  ) : null}
                  <Text style={styles.currentAmountText}>
                    {pick('Mevcut:', 'Current:')} {formatDecimal(model.initialAmount)} {displayUnitLabel}
                  </Text>
                  {isHydrating ? (
                    <ActivityIndicator size="small" color={colors.textMuted} />
                  ) : null}
                </View>
              </View>

              <TouchableOpacity
                onPress={onClose}
                disabled={isSaving}
                style={[styles.closeBtn, isSaving && { opacity: 0.35 }]}
                accessibilityRole="button"
                accessibilityLabel={pick('Düzenleme penceresini kapat', 'Close edit sheet')}
              >
                <Ionicons name="close" size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {/* Amount Input Field */}
            <View style={styles.section}>
              <Text style={styles.fieldLabel}>
                {isServingMode
                  ? pick(
                      `PORSİYON / ADET (${displayUnitLabel.toLocaleUpperCase(locale)})`,
                      `SERVINGS / COUNT (${displayUnitLabel.toLocaleUpperCase(locale)})`
                    )
                  : pick(
                      `MİKTAR (${displayUnitLabel.toLocaleUpperCase(locale)})`,
                      `AMOUNT (${displayUnitLabel.toLocaleUpperCase(locale)})`
                    )}
              </Text>
              <View style={styles.amountInputRow}>
                <TextInput
                  style={styles.amountInput}
                  value={amountText}
                  onChangeText={handleAmountChange}
                  keyboardType="decimal-pad"
                  selectTextOnFocus
                  editable={!isSaving}
                  placeholder={formatDecimal(model.initialAmount)}
                  placeholderTextColor={colors.textMuted}
                  accessibilityLabel={pick(`Miktar, ${displayUnitLabel}`, `Amount, ${displayUnitLabel}`)}
                />
                <View
                  style={[
                    styles.unitBadge,
                    isServingMode && styles.unitBadgeServing,
                  ]}
                >
                  <Text
                    style={[
                      styles.unitBadgeText,
                      isServingMode && styles.unitBadgeTextServing,
                    ]}
                  >
                    {displayUnitLabel}
                  </Text>
                </View>
              </View>
              {conversionHint ? (
                <Text style={styles.conversionHint}>{conversionHint}</Text>
              ) : null}
              {preview.conversionError ? (
                <Text style={styles.inlineError}>{preview.conversionError}</Text>
              ) : null}
            </View>

            {/* Read-Only Recomputed Macros (No Free-Form Macro Editing) */}
            <View style={styles.macroPreviewCard}>
              <View style={styles.macroPreviewTop}>
                <Text style={styles.macroPreviewLabel}>
                  {pick('HESAPLANAN DEĞERLER', 'CALCULATED VALUES')}
                </Text>
                <Text style={styles.macroPreviewKcal}>
                  {preview.macros.calories} kcal
                </Text>
              </View>
              <View style={styles.macroPillsRow}>
                <View style={[styles.macroPill, { backgroundColor: colors.pastel.blueBg }]}>
                  <Text style={[styles.macroPillText, { color: colors.pastel.blue }]}>
                    P {formatDecimal(preview.macros.protein) || '0'} g
                  </Text>
                </View>
                <View style={[styles.macroPill, { backgroundColor: colors.pastel.amberBg }]}>
                  <Text style={[styles.macroPillText, { color: colors.pastel.amber }]}>
                    {pick('K', 'C')} {formatDecimal(preview.macros.carbs) || '0'} g
                  </Text>
                </View>
                <View style={[styles.macroPill, { backgroundColor: colors.pastel.roseBg }]}>
                  <Text style={[styles.macroPillText, { color: colors.pastel.rose }]}>
                    {pick('Y', 'F')} {formatDecimal(preview.macros.fat) || '0'} g
                  </Text>
                </View>
              </View>
            </View>

            {/* Meal Selector */}
            <View style={styles.section}>
              <Text style={styles.fieldLabel}>{pick('ÖĞÜN', 'MEAL')}</Text>
              <View style={styles.mealStrip} accessibilityRole="radiogroup">
                {COMPOSER_MEAL_ORDER.map(m => {
                  const isSelected = m === selectedMeal;
                  return (
                    <TouchableOpacity
                      key={m}
                      style={[
                        styles.mealPill,
                        isSelected && styles.mealPillSelected,
                      ]}
                      disabled={isSaving}
                      onPress={() => {
                        setSelectedMeal(m);
                        setErrorText(null);
                      }}
                      activeOpacity={0.75}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: isSelected }}
                    >
                      <Text
                        style={[
                          styles.mealPillText,
                          isSelected && styles.mealPillTextSelected,
                        ]}
                        numberOfLines={1}
                      >
                        {translateMealType(m.toLowerCase(), language)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            {/* Error Banner */}
            {errorText ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Ionicons name="alert-circle-outline" size={16} color={colors.pastel.rose} />
                <Text style={styles.errorBannerText}>{errorText}</Text>
              </View>
            ) : null}

            {/* Destructive delete — the single visible delete affordance (no gesture needed) */}
            {onRequestDelete ? (
              <TouchableOpacity
                style={styles.deleteBtn}
                onPress={() => {
                  if (isSaving) return;
                  onClose();
                  onRequestDelete(entry);
                }}
                disabled={isSaving}
                activeOpacity={0.8}
                accessibilityRole="button"
                accessibilityLabel={pick(`${entry.name} kaydını sil`, `Delete ${entry.name} entry`)}
                testID={`edit-entry-delete-${entry.entryId}`}
              >
                <Ionicons name="trash-outline" size={15} color={colors.pastel.rose} />
                <Text style={styles.deleteBtnText}>{pick('Kaydı Sil', 'Delete Entry')}</Text>
              </TouchableOpacity>
            ) : null}

            {/* Primary Save CTA */}
            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={onClose}
                disabled={isSaving}
                activeOpacity={0.75}
              >
                <Text style={styles.cancelBtnText}>{pick('Vazgeç', 'Cancel')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.saveBtn, !canSave && styles.saveBtnDisabled]}
                onPress={handleSave}
                disabled={!canSave}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityLabel={pick('Değişiklikleri kaydet', 'Save changes')}
              >
                {isSaving ? (
                  <ActivityIndicator size="small" color={colors.primaryText} />
                ) : null}
                <Text style={styles.saveBtnText}>
                  {isSaving ? pick('Kaydediliyor…', 'Saving…') : pick('Kaydet', 'Save')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
};

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    scrim: {
      flex: 1,
      backgroundColor: 'rgba(0, 0, 0, 0.65)',
      justifyContent: 'flex-end',
    },
    scrimBackdrop: {
      flex: 1,
    },
    sheetOuter: {
      width: '100%',
    },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderTopWidth: 1,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 16,
      paddingTop: 8,
      gap: 14,
    },
    handleWrap: {
      alignItems: 'center',
      paddingBottom: 4,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.borderDark,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
    },
    headerTitleCol: {
      flex: 1,
      gap: 4,
    },
    sheetTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    currentMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    brandChip: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 4,
      paddingHorizontal: 5,
      paddingVertical: 1,
    },
    brandChipText: {
      fontSize: 10,
      fontWeight: '600',
      color: colors.textMuted,
    },
    currentAmountText: {
      fontSize: 12,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    closeBtn: {
      width: COMPOSER_MIN_TOUCH_TARGET,
      height: COMPOSER_MIN_TOUCH_TARGET,
      minWidth: COMPOSER_MIN_TOUCH_TARGET,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      borderRadius: 8,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
    },
    section: {
      gap: 6,
    },
    fieldLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.8,
      color: colors.textMuted,
    },
    amountInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 6,
      minHeight: 48,
      gap: 10,
    },
    amountInput: {
      flex: 1,
      fontSize: 18,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
      paddingVertical: 0,
    },
    unitBadge: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    unitBadgeServing: {
      backgroundColor: colors.pastel.amberBg,
      borderColor: colors.pastel.amber,
    },
    unitBadgeText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textSecondary,
    },
    unitBadgeTextServing: {
      color: colors.pastel.amber,
    },
    conversionHint: {
      fontSize: 11,
      color: colors.textMuted,
      fontVariant: ['tabular-nums'],
    },
    inlineError: {
      fontSize: 11,
      color: colors.pastel.rose,
      fontWeight: '600',
    },
    macroPreviewCard: {
      backgroundColor: colors.surfaceSubtle,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      padding: 12,
      gap: 8,
    },
    macroPreviewTop: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 6,
    },
    macroPreviewLabel: {
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.8,
      color: colors.textMuted,
    },
    macroPreviewKcal: {
      fontSize: 16,
      fontWeight: '800',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    macroPillsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    macroPill: {
      flex: 1,
      minWidth: 82,
      borderRadius: 6,
      paddingVertical: 6,
      paddingHorizontal: 6,
      alignItems: 'center',
    },
    macroPillText: {
      fontSize: 12,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    mealStrip: {
      flexDirection: 'row',
      gap: 6,
    },
    mealPill: {
      flex: 1,
      minWidth: 0,
      minHeight: COMPOSER_MIN_TOUCH_TARGET,
      paddingVertical: 6,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    mealPillSelected: {
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.primary,
      borderWidth: 1.5,
    },
    mealPillText: {
      fontSize: 12,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    mealPillTextSelected: {
      color: colors.textPrimary,
      fontWeight: '700',
    },
    errorBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: colors.pastel.roseBg,
      borderWidth: 1,
      borderColor: colors.pastel.rose,
      borderRadius: 8,
      padding: 10,
    },
    errorBannerText: {
      flex: 1,
      fontSize: 12,
      color: colors.pastel.rose,
      lineHeight: 17,
    },
    actionsRow: {
      flexDirection: 'row',
      gap: 10,
      marginTop: 2,
    },
    deleteBtn: {
      minHeight: 44,
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.pastel.rose,
      backgroundColor: colors.pastel.roseBg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
    },
    deleteBtnText: {
      fontSize: 13,
      fontWeight: '700',
      color: colors.pastel.rose,
    },
    cancelBtn: {
      flex: 1,
      minHeight: 46,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceSubtle,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelBtnText: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    saveBtn: {
      flex: 2,
      minHeight: 46,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: 8,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
    },
    saveBtnDisabled: {
      opacity: 0.45,
    },
    saveBtnText: {
      fontSize: 14,
      fontWeight: '700',
      color: colors.primaryText,
    },
  });
