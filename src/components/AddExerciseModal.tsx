import React, { useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS , useTheme , subscribeTheme } from '../theme';
import { useI18n, translateCategory, translateEquipment } from '../i18n';
import { Exercise, MuscleCategory, EquipmentType } from '../types/fitness';
import { EXERCISE_CATEGORIES } from '../utils/exerciseHelpers';
import { classifySubMuscles } from '../services/muscleTaxonomy';

interface AddExerciseModalProps {
  visible: boolean;
  onClose: () => void;
  onSave: (exercise: Exercise) => void;
}

const CATEGORIES = EXERCISE_CATEGORIES;

const EQUIPMENTS: EquipmentType[] = [
  'Barbell',
  'Dumbbell',
  'Makine',
  'Kablo',
  'Vücut Ağırlığı',
  'Kardiyo Cihazı',
  'Diğer',
];

export const AddExerciseModal: React.FC<AddExerciseModalProps> = ({
  visible,
  onClose,
  onSave,
}) => {
  useTheme();
  const { pick, language } = useI18n();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<MuscleCategory>('Göğüs');
  const [equipment, setEquipment] = useState<EquipmentType>('Barbell');
  const [targetMuscle, setTargetMuscle] = useState('');
  const [instructions, setInstructions] = useState('');

  const handleSave = () => {
    if (!name.trim()) return;

    // Seed the sub-muscle taxonomy so custom lifts take part in substitution matching.
    // The classifier is only a seed: the fields stay editable on the exercise.
    const muscles = classifySubMuscles({
      name: name.trim(),
      category,
      equipment,
      targetMuscle: targetMuscle.trim() || undefined,
    });

    const newExercise: Exercise = {
      id: `custom_ex_${Date.now()}`,
      name: name.trim(),
      category,
      equipment,
      targetMuscle: targetMuscle.trim() || undefined,
      primaryMuscles: muscles.primaryMuscles,
      secondaryMuscles: muscles.secondaryMuscles,
      instructions: instructions.trim() || undefined,
      isCustom: true,
    };

    onSave(newExercise);
    handleClose();
  };

  const handleClose = () => {
    setName('');
    setCategory('Göğüs');
    setEquipment('Barbell');
    setTargetMuscle('');
    setInstructions('');
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <View style={styles.overlay}>
        <View style={styles.container}>
          <View style={styles.header}>
            <Text style={styles.title}>{pick('Yeni Egzersiz Ekle', 'Add New Exercise')}</Text>
            <TouchableOpacity onPress={handleClose}>
              <Ionicons name="close-circle" size={26} color={COLORS.textMuted} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.form} showsVerticalScrollIndicator={false}>
            <Text style={styles.label}>{pick('Egzersiz Adı *', 'Exercise Name *')}</Text>
            <TextInput
              style={styles.input}
              placeholder={pick('Örn. Incline Cable Fly', 'e.g. Incline Cable Fly')}
              placeholderTextColor={COLORS.textMuted}
              value={name}
              onChangeText={setName}
            />

            <Text style={styles.label}>
              {pick('Kas Grubu (Kategori)', 'Muscle Group (Category)')}
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}>
              {CATEGORIES.map(cat => (
                <TouchableOpacity
                  key={cat}
                  style={[
                    styles.chip,
                    category === cat && styles.chipSelected,
                  ]}
                  onPress={() => setCategory(cat)}
                >
                  <Text
                    style={[
                      styles.chipText,
                      category === cat && styles.chipTextSelected,
                    ]}
                  >
                    {translateCategory(cat, language)}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <Text style={styles.label}>{pick('Ekipman Türü', 'Equipment Type')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}>
              {EQUIPMENTS.map(eq => (
                <TouchableOpacity
                  key={eq}
                  style={[
                    styles.chip,
                    equipment === eq && styles.chipSelected,
                  ]}
                  onPress={() => setEquipment(eq)}
                >
                  <Text
                    style={[
                      styles.chipText,
                      equipment === eq && styles.chipTextSelected,
                    ]}
                  >
                    {translateEquipment(eq, language)}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <Text style={styles.label}>
              {pick('Hedef Alt Kas (İsteğe Bağlı)', 'Target Sub-Muscle (Optional)')}
            </Text>
            <TextInput
              style={styles.input}
              placeholder={pick('Örn. Üst Göğüs İç Kısım', 'e.g. Upper Inner Chest')}
              placeholderTextColor={COLORS.textMuted}
              value={targetMuscle}
              onChangeText={setTargetMuscle}
            />

            <Text style={styles.label}>
              {pick('Uygulama Açıklaması / İpuçları', 'Instructions / Form Cues')}
            </Text>
            <TextInput
              style={[styles.input, styles.textArea]}
              placeholder={pick('Egzersiz ipuçları...', 'Form cues and tips...')}
              placeholderTextColor={COLORS.textMuted}
              multiline
              numberOfLines={3}
              value={instructions}
              onChangeText={setInstructions}
            />
          </ScrollView>

          <View style={styles.footer}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onClose}>
              <Text style={styles.cancelBtnText}>{pick('İptal', 'Cancel')}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.saveBtn, !name.trim() && styles.saveBtnDisabled]}
              onPress={handleSave}
              disabled={!name.trim()}
            >
              <Text style={styles.saveBtnText}>{pick('Kaydet', 'Save')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const createStyles = () => StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'flex-end',
  },
  container: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    maxHeight: '85%',
    padding: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  form: {
    marginVertical: 14,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginBottom: 6,
    marginTop: 10,
  },
  input: {
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    color: COLORS.textPrimary,
    fontSize: 14,
  },
  textArea: {
    borderRadius: 8,
    height: 70,
    textAlignVertical: 'top',
  },
  chipRow: {
    flexDirection: 'row',
    marginBottom: 6,
  },
  chip: {
    backgroundColor: COLORS.surfaceSubtle,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginRight: 8,
  },
  chipSelected: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  chipText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  chipTextSelected: {
    color: COLORS.primaryText,
    fontWeight: '700',
  },
  footer: {
    flexDirection: 'row',
    gap: 12,
    paddingTop: 10,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSubtle,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cancelBtnText: {
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  saveBtn: {
    flex: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 6,
    backgroundColor: COLORS.primary,
  },
  saveBtnDisabled: {
    opacity: 0.5,
  },
  saveBtnText: {
    color: COLORS.primaryText,
    fontWeight: '800',
  },
});

let styles = createStyles();
subscribeTheme(() => {
  styles = createStyles();
});
