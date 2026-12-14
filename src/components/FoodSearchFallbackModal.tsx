import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ThemeColors, useTheme } from '../theme';
import { useI18n } from '../i18n';
import {
  CUSTOM_FOOD_TYPE,
  CUSTOM_FOOD_UI_COPY,
  FatSecretClient,
  FoodSearchResult,
  ResolvedFoodCandidate,
  bindCustomFoodToCandidate,
  foldTurkishSearchText,
  hydrateSearchResultCandidate,
  mapFatSecretErrorToTurkish,
  normalizeSearchQuery,
  searchFoodsAugmented,
} from '../services/fatsecret';

export interface FoodSearchFallbackModalProps {
  visible: boolean;
  initialQuery: string;
  preferMl?: boolean;
  client: FatSecretClient;
  onSelectCandidate: (candidate: ResolvedFoodCandidate) => void;
  onClose: () => void;
}

function toDisplayTitleCase(value: string, locale: string): string {
  return value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toLocaleUpperCase(locale) + word.slice(1))
    .join(' ');
}

export const FoodSearchFallbackModal: React.FC<FoodSearchFallbackModalProps> = ({
  visible,
  initialQuery,
  preferMl = false,
  client,
  onSelectCandidate,
  onClose,
}) => {
  const { colors } = useTheme();
  const { pick, locale, language } = useI18n();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<FoodSearchResult[]>([]);
  const [noBrandMatchHint, setNoBrandMatchHint] = useState<string | null>(null);
  const [matchedBrand, setMatchedBrand] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [hydratingFoodId, setHydratingFoodId] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  // Inline custom branded food binding state
  const [bindingHit, setBindingHit] = useState<FoodSearchResult | null>(null);
  const [customBrandInput, setCustomBrandInput] = useState('');
  const [customNameInput, setCustomNameInput] = useState('');
  const [isSavingCustom, setIsSavingCustom] = useState(false);
  const [customNotice, setCustomNotice] = useState<string | null>(null);
  const [customFormError, setCustomFormError] = useState<string | null>(null);

  const reqIdRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      const reqId = ++reqIdRef.current;

      if (!trimmed) {
        setResults([]);
        setNoBrandMatchHint(null);
        setMatchedBrand(null);
        setErrorText(null);
        setIsSearching(false);
        setHasSearched(false);
        return;
      }

      setIsSearching(true);
      setErrorText(null);
      try {
        const augmented = await searchFoodsAugmented(trimmed, client, {
          maxResults: 10,
        });
        if (reqId !== reqIdRef.current) return;
        setResults(augmented.results);
        setNoBrandMatchHint(augmented.noBrandMatchHint ?? null);
        setMatchedBrand(augmented.normalized.matchedBrand);
        setHasSearched(true);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        setErrorText(mapFatSecretErrorToTurkish(err).title);
        setResults([]);
        setNoBrandMatchHint(null);
        setMatchedBrand(null);
        setHasSearched(true);
      } finally {
        if (reqId === reqIdRef.current) {
          setIsSearching(false);
        }
      }
    },
    [client]
  );

  useEffect(() => {
    if (!visible) return;
    setQuery(initialQuery);
    setBindingHit(null);
    setCustomNotice(null);
    setCustomFormError(null);
    if (initialQuery.trim()) {
      runSearch(initialQuery);
    } else {
      setResults([]);
      setNoBrandMatchHint(null);
      setMatchedBrand(null);
      setHasSearched(false);
      setErrorText(null);
    }
  }, [visible, initialQuery, runSearch]);

  useEffect(() => {
    if (!visible) return;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setNoBrandMatchHint(null);
      setMatchedBrand(null);
      setHasSearched(false);
      setErrorText(null);
      return;
    }
    debounceRef.current = setTimeout(() => {
      runSearch(trimmed);
    }, 350);

    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [query, visible, runSearch]);

  const handlePickResult = async (hit: FoodSearchResult) => {
    setHydratingFoodId(hit.foodId);
    setErrorText(null);
    try {
      const hydrated = await hydrateSearchResultCandidate(hit, client, preferMl);
      if (!hydrated) {
        setErrorText(
          pick(
            'Bu besin için porsiyon bilgisi bulunamadı.',
            'No serving information found for this food.'
          )
        );
        return;
      }
      onSelectCandidate(hydrated);
    } catch (err) {
      setErrorText(mapFatSecretErrorToTurkish(err).title);
    } finally {
      setHydratingFoodId(null);
    }
  };

  const handleOpenBindCustomForm = (hit: FoodSearchResult) => {
    const cleaned = normalizeSearchQuery(query).cleanedTurkishQuery || query.trim();
    setBindingHit(hit);
    setCustomBrandInput(matchedBrand ? toDisplayTitleCase(matchedBrand, locale) : '');
    setCustomNameInput(toDisplayTitleCase(cleaned || hit.name, locale));
    setCustomFormError(null);
    setCustomNotice(null);
  };

  const handleSaveCustomFood = async () => {
    if (!bindingHit || isSavingCustom) return;
    const brandName = customBrandInput.trim();
    const displayName = customNameInput.trim();
    if (!brandName) {
      setCustomFormError(
        pick(CUSTOM_FOOD_UI_COPY.validationEmptyBrand, 'Please enter a brand name.')
      );
      return;
    }
    if (!displayName) {
      setCustomFormError(
        pick(CUSTOM_FOOD_UI_COPY.validationEmptyName, 'Please enter a food name.')
      );
      return;
    }

    setIsSavingCustom(true);
    setCustomFormError(null);
    try {
      const hydrated = await hydrateSearchResultCandidate(bindingHit, client, preferMl);
      if (!hydrated) {
        setCustomFormError(
          pick(
            'Bu besin için porsiyon bilgisi bulunamadı.',
            'No serving information found for this food.'
          )
        );
        return;
      }

      const rawAlias = query.trim();
      await bindCustomFoodToCandidate({
        displayName,
        brandName,
        aliases: rawAlias && rawAlias.toLowerCase() !== displayName.toLowerCase() ? [rawAlias] : [],
        candidate: hydrated,
      });

      setBindingHit(null);
      setCustomNotice(pick(CUSTOM_FOOD_UI_COPY.savedNotice, 'Custom food saved.'));
      // Re-run augmented search so the newly saved custom food immediately ranks first with "Özel Kayıt".
      await runSearch(query);
    } catch (err) {
      setCustomFormError(
        err instanceof Error ? err.message : mapFatSecretErrorToTurkish(err).title
      );
    } finally {
      setIsSavingCustom(false);
    }
  };

  const didYouMeanEnglish = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const normalized = normalizeSearchQuery(trimmed);
    if (
      !normalized.englishQuery ||
      foldTurkishSearchText(normalized.englishQuery) === normalized.foldedTurkishQuery
    ) {
      return null;
    }
    return normalized.englishQuery;
  }, [query]);

  const localizedNoBrandHint = useMemo(() => {
    if (!noBrandMatchHint) return null;
    if (language === 'tr') return noBrandMatchHint;
    if (matchedBrand) {
      return `No exact FatSecret match for "${toDisplayTitleCase(matchedBrand, locale)}". Showing similar generic foods — you can save a custom brand match below.`;
    }
    return 'No exact brand match in FatSecret. Showing similar generic foods — you can save a custom brand match below.';
  }, [noBrandMatchHint, matchedBrand, language, locale]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.sheetWrap}
        >
          <View
            style={[
              styles.sheet,
              { paddingBottom: Math.max(insets.bottom, 16) },
            ]}
          >
            <View style={styles.handleWrap}>
              <View style={styles.handle} />
            </View>

            <View style={styles.header}>
              <Text style={styles.title}>{pick('Başka besin ara', 'Search another food')}</Text>
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeBtn}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityRole="button"
                accessibilityLabel={pick('Aramayı kapat', 'Close search')}
              >
                <Ionicons name="close" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.searchBarWrap}>
              <View style={styles.searchBar}>
                <Ionicons name="search" size={16} color={colors.textMuted} />
                <TextInput
                  style={styles.searchInput}
                  placeholder={pick('Besin adı veya marka yaz…', 'Type a food name or brand…')}
                  placeholderTextColor={colors.textMuted}
                  value={query}
                  onChangeText={text => {
                    setQuery(text);
                    setBindingHit(null);
                    setCustomFormError(null);
                  }}
                  returnKeyType="search"
                  onSubmitEditing={() => {
                    if (debounceRef.current) {
                      clearTimeout(debounceRef.current);
                      debounceRef.current = null;
                    }
                    runSearch(query);
                  }}
                  autoCorrect={false}
                  autoFocus
                />
                {query.length > 0 ? (
                  <TouchableOpacity
                    onPress={() => {
                      setQuery('');
                      setBindingHit(null);
                      setCustomNotice(null);
                    }}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  >
                    <Ionicons name="close-circle" size={16} color={colors.textMuted} />
                  </TouchableOpacity>
                ) : null}
              </View>
              {didYouMeanEnglish ? (
                <TouchableOpacity
                  onPress={() => {
                    if (debounceRef.current) {
                      clearTimeout(debounceRef.current);
                      debounceRef.current = null;
                    }
                    setQuery(didYouMeanEnglish);
                    runSearch(didYouMeanEnglish);
                  }}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel={pick(
                    `Şunu mu aradınız: ${didYouMeanEnglish}`,
                    `Did you mean: ${didYouMeanEnglish}`
                  )}
                >
                  <Text style={styles.aliasHint}>
                    {pick(
                      `Şunu mu aradınız: "${didYouMeanEnglish}"?`,
                      `Did you mean: "${didYouMeanEnglish}"?`
                    )}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <ScrollView
              style={styles.list}
              contentContainerStyle={styles.listContent}
              keyboardShouldPersistTaps="handled"
            >
              {customNotice ? (
                <View style={styles.savedNoticeBanner}>
                  <Ionicons
                    name="checkmark-circle"
                    size={15}
                    color={colors.pastel.green}
                  />
                  <Text style={styles.savedNoticeText}>{customNotice}</Text>
                </View>
              ) : null}

              {localizedNoBrandHint ? (
                <View style={styles.noBrandBanner}>
                  <Ionicons
                    name="information-circle-outline"
                    size={16}
                    color={colors.pastel.amber}
                  />
                  <Text style={styles.noBrandBannerText}>{localizedNoBrandHint}</Text>
                </View>
              ) : null}

              {/* Inline Custom Branded Food Save Form */}
              {bindingHit ? (
                <View style={styles.customFormCard}>
                  <View style={styles.customFormHeader}>
                    <Text style={styles.customFormTitle}>
                      {pick(CUSTOM_FOOD_UI_COPY.createModalTitle, 'Save Custom Branded Food')}
                    </Text>
                    <TouchableOpacity
                      onPress={() => setBindingHit(null)}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Ionicons name="close" size={16} color={colors.textMuted} />
                    </TouchableOpacity>
                  </View>

                  <Text style={styles.customBoundHint} numberOfLines={1}>
                    {pick(CUSTOM_FOOD_UI_COPY.boundSourcePrefix, 'Nutrition source')}: {bindingHit.name}
                  </Text>

                  <View style={styles.customFieldRow}>
                    <View style={styles.customFieldCol}>
                      <Text style={styles.customFieldLabel}>
                        {pick(CUSTOM_FOOD_UI_COPY.brandFieldLabel, 'Brand')}
                      </Text>
                      <TextInput
                        style={styles.customFieldInput}
                        value={customBrandInput}
                        onChangeText={setCustomBrandInput}
                        placeholder={pick(CUSTOM_FOOD_UI_COPY.brandPlaceholder, 'e.g. Chobani')}
                        placeholderTextColor={colors.textMuted}
                      />
                    </View>
                    <View style={[styles.customFieldCol, { flex: 1.4 }]}>
                      <Text style={styles.customFieldLabel}>
                        {pick(CUSTOM_FOOD_UI_COPY.nameFieldLabel, 'Food name')}
                      </Text>
                      <TextInput
                        style={styles.customFieldInput}
                        value={customNameInput}
                        onChangeText={setCustomNameInput}
                        placeholder={pick(CUSTOM_FOOD_UI_COPY.namePlaceholder, 'e.g. Greek Yogurt')}
                        placeholderTextColor={colors.textMuted}
                      />
                    </View>
                  </View>

                  {customFormError ? (
                    <Text style={styles.customFormError}>{customFormError}</Text>
                  ) : null}

                  <View style={styles.customFormActions}>
                    <TouchableOpacity
                      style={styles.customCancelBtn}
                      onPress={() => setBindingHit(null)}
                      disabled={isSavingCustom}
                    >
                      <Text style={styles.customCancelBtnText}>{pick('Vazgeç', 'Cancel')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.customSaveBtn}
                      onPress={handleSaveCustomFood}
                      disabled={isSavingCustom}
                      activeOpacity={0.8}
                    >
                      {isSavingCustom ? (
                        <ActivityIndicator size="small" color={colors.primaryText} />
                      ) : (
                        <Text style={styles.customSaveBtnText}>
                          {pick(CUSTOM_FOOD_UI_COPY.saveButtonLabel, 'Save')}
                        </Text>
                      )}
                    </TouchableOpacity>
                  </View>
                </View>
              ) : null}

              {isSearching ? (
                <View style={styles.centerState}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.mutedText}>
                    {pick('Besinler aranıyor…', 'Searching foods…')}
                  </Text>
                </View>
              ) : errorText ? (
                <View style={styles.centerState}>
                  <Text style={styles.errorText}>{errorText}</Text>
                  <TouchableOpacity
                    style={styles.retryBtn}
                    onPress={() => runSearch(query)}
                  >
                    <Text style={styles.retryBtnText}>{pick('Tekrar dene', 'Try again')}</Text>
                  </TouchableOpacity>
                </View>
              ) : hasSearched && results.length === 0 ? (
                <View style={styles.centerState}>
                  <Text style={styles.mutedText}>
                    {pick(
                      `"${query.trim()}" için sonuç bulunamadı.`,
                      `No results found for "${query.trim()}".`
                    )}
                  </Text>
                </View>
              ) : (
                results.map((hit, idx) => {
                  const isHydrating = hydratingFoodId === hit.foodId;
                  const isCustom = hit.foodType === CUSTOM_FOOD_TYPE;
                  const isBrand = !isCustom && (hit.foodType === 'Brand' || Boolean(hit.brandName));
                  const canBindCustom = Boolean(noBrandMatchHint) && !isCustom;

                  return (
                    <View
                      key={`${hit.foodType}_${hit.foodId || `hit_${idx}`}_${idx}`}
                      style={[
                        styles.resultCard,
                        isCustom && styles.resultCardCustom,
                      ]}
                    >
                      <TouchableOpacity
                        style={styles.resultRow}
                        onPress={() => handlePickResult(hit)}
                        disabled={hydratingFoodId !== null}
                        activeOpacity={0.75}
                      >
                        <View style={styles.resultLeft}>
                          <View style={styles.resultTitleRow}>
                            <Text style={styles.resultName} numberOfLines={1}>
                              {hit.name}
                            </Text>
                            {isCustom ? (
                              <View
                                style={[
                                  styles.typePill,
                                  { backgroundColor: colors.pastel.lavenderBg },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.typePillText,
                                    { color: colors.pastel.lavender },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {pick(CUSTOM_FOOD_UI_COPY.badgeLabel, 'Custom')}
                                </Text>
                              </View>
                            ) : (
                              <View
                                style={[
                                  styles.typePill,
                                  {
                                    backgroundColor: isBrand
                                      ? colors.pastel.cyanBg
                                      : colors.surfaceSubtle,
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.typePillText,
                                    {
                                      color: isBrand
                                        ? colors.pastel.cyan
                                        : colors.textSecondary,
                                    },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {isBrand
                                    ? hit.brandName || pick('Marka', 'Brand')
                                    : pick('Genel', 'Generic')}
                                </Text>
                              </View>
                            )}
                          </View>
                          <Text style={styles.resultSub} numberOfLines={1}>
                            {isCustom
                              ? hit.description
                              : hit.servingDescription || hit.description}
                          </Text>
                        </View>

                        {isHydrating ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : hit.calories !== undefined ? (
                          <Text style={styles.resultKcal}>{Math.round(hit.calories)} kcal</Text>
                        ) : null}
                      </TouchableOpacity>

                      {canBindCustom ? (
                        <TouchableOpacity
                          style={styles.bindCustomRowBtn}
                          onPress={() => handleOpenBindCustomForm(hit)}
                          disabled={hydratingFoodId !== null || isSavingCustom}
                          activeOpacity={0.75}
                          accessibilityRole="button"
                          accessibilityLabel={pick(
                            CUSTOM_FOOD_UI_COPY.createCtaLabel,
                            'Save as custom brand'
                          )}
                        >
                          <Ionicons
                            name="bookmark-outline"
                            size={12}
                            color={colors.pastel.amber}
                          />
                          <Text style={styles.bindCustomRowBtnText}>
                            {pick(CUSTOM_FOOD_UI_COPY.createCtaLabel, 'Save as custom brand')}
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  );
                })
              )}
            </ScrollView>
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
    sheetWrap: {
      width: '100%',
      maxHeight: '85%',
    },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 14,
      borderTopRightRadius: 14,
      borderTopWidth: 1,
      borderColor: colors.border,
      maxHeight: '100%',
    },
    handleWrap: {
      alignItems: 'center',
      paddingTop: 8,
      paddingBottom: 6,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.borderDark,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 14,
      paddingBottom: 8,
    },
    title: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    closeBtn: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    searchBarWrap: {
      paddingHorizontal: 14,
      paddingBottom: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      gap: 6,
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 8,
      paddingHorizontal: 10,
      height: 42,
      gap: 8,
    },
    searchInput: {
      flex: 1,
      color: colors.textPrimary,
      fontSize: 13,
    },
    aliasHint: {
      fontSize: 11,
      color: colors.pastel.cyan,
      fontWeight: '600',
    },
    list: {
      maxHeight: 400,
    },
    listContent: {
      padding: 14,
      gap: 8,
    },
    savedNoticeBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      backgroundColor: colors.pastel.greenBg,
      borderWidth: 1,
      borderColor: colors.pastel.green,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    savedNoticeText: {
      flex: 1,
      fontSize: 11,
      fontWeight: '600',
      color: colors.pastel.green,
    },
    noBrandBanner: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 7,
      backgroundColor: colors.pastel.amberBg,
      borderWidth: 1,
      borderColor: colors.pastel.amber,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    noBrandBannerText: {
      flex: 1,
      fontSize: 11,
      fontWeight: '600',
      color: colors.pastel.amber,
      lineHeight: 16,
    },
    customFormCard: {
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.pastel.amber,
      borderRadius: 9,
      padding: 10,
      gap: 8,
    },
    customFormHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    customFormTitle: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    customBoundHint: {
      fontSize: 11,
      color: colors.textSecondary,
    },
    customFieldRow: {
      flexDirection: 'row',
      gap: 8,
    },
    customFieldCol: {
      flex: 1,
      gap: 3,
    },
    customFieldLabel: {
      fontSize: 10,
      fontWeight: '700',
      color: colors.textMuted,
    },
    customFieldInput: {
      backgroundColor: colors.inputBg,
      borderWidth: 1,
      borderColor: colors.borderDark,
      borderRadius: 6,
      paddingHorizontal: 8,
      height: 34,
      fontSize: 12,
      color: colors.textPrimary,
    },
    customFormError: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.pastel.rose,
    },
    customFormActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: 8,
    },
    customCancelBtn: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    customCancelBtnText: {
      fontSize: 11,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    customSaveBtn: {
      backgroundColor: colors.primary,
      borderRadius: 6,
      paddingHorizontal: 12,
      paddingVertical: 6,
      minWidth: 68,
      alignItems: 'center',
    },
    customSaveBtnText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.primaryText,
    },
    centerState: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 24,
      gap: 10,
    },
    mutedText: {
      fontSize: 12,
      color: colors.textSecondary,
    },
    errorText: {
      fontSize: 12,
      color: colors.pastel.rose,
      fontWeight: '600',
    },
    retryBtn: {
      borderWidth: 1,
      borderColor: colors.borderDark,
      backgroundColor: colors.surfaceSubtle,
      borderRadius: 7,
      paddingHorizontal: 12,
      paddingVertical: 7,
    },
    retryBtnText: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    resultCard: {
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 9,
      overflow: 'hidden',
    },
    resultCardCustom: {
      borderColor: colors.pastel.lavender,
    },
    resultRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 11,
      paddingVertical: 10,
      gap: 10,
    },
    resultLeft: {
      flex: 1,
      gap: 3,
    },
    resultTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    resultName: {
      flex: 1,
      fontSize: 13,
      fontWeight: '700',
      color: colors.textPrimary,
    },
    typePill: {
      borderRadius: 4,
      paddingHorizontal: 6,
      paddingVertical: 2,
      maxWidth: 96,
    },
    typePillText: {
      fontSize: 10,
      fontWeight: '700',
    },
    resultSub: {
      fontSize: 11,
      color: colors.textMuted,
    },
    resultKcal: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    bindCustomRowBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      backgroundColor: colors.pastel.amberBg,
      paddingHorizontal: 11,
      paddingVertical: 6,
    },
    bindCustomRowBtnText: {
      fontSize: 11,
      fontWeight: '700',
      color: colors.pastel.amber,
    },
  });
